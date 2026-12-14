/**
 * Contract Signing Scope — route-level integration test (Task #475 / Faz S4).
 *
 * Verifies two security fixes:
 *
 *   C1  self-fill email rebind lock
 *       - POST /public/sign/:token/send-code with a DIFFERENT email on a
 *         session that has expectedEmail set → 409 (email_mismatch)
 *       - POST /public/sign/:token/send-code with the SAME email → 503 delivery-unconfirmed when email is disabled
 *       - POST /public/sign/:token/verify-code with a different email → 409
 *       - admin_driven: behaviour unchanged (still 403 on mismatch; match reaches delivery-disabled 503)
 *       - self_fill session with NO pre-set email: valid email reaches the disabled delivery fence
 *
 *   C2  contracts branch scope (already in place — regression guard)
 *       - branch-limited manager (branchA) GET /contracts/sessions → only own branch
 *       - branch-limited manager (branchA) GET /contracts/signed  → only own branch
 *       - branch-limited manager (branchA) DELETE /contracts/sessions/:id
 *         on a branchB session → 403
 *       - super_admin sees all sessions
 *
 * Run with:
 *   pnpm --filter @workspace/api-server run test:contract-signing-scope
 */
import { fixtureSession } from "./privileged-write-fixture";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import express, { type Express, type Request } from "express";
import { eq, inArray, and } from "drizzle-orm";
import {
  db,
  usersTable,
  agentsTable,
  branchesTable,
  agentBranchesTable,
  contractTemplatesTable,
  signingSessionsTable,
  signedContractsTable,
  emailVerificationCodesTable,
} from "@workspace/db";
import { createSigningToken } from "../src/lib/signingTokens.js";

import publicSigningRouter from "../src/routes/publicSigning.js";
import contractsRouter from "../src/routes/contracts.js";

assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false", "Scope tests must not contact live providers");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true", "Scope tests exercise the delivery-disabled contract");
function assertIdentityAcceptedDeliveryBlocked(result: {status: number; data: unknown}) {
  assert.equal(result.status, 503);
  assert.equal((result.data as {code: string}).code, "verification_delivery_unconfirmed");
}
const RUN_ID = `css_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const TEST_COMPANY_SIGNATURE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// ---------------------------------------------------------------------------
// Mutable user injected per-request — bypasses the real auth stack.
// ---------------------------------------------------------------------------
let currentUser: {
  id: number;
  role: string;
  isActive: boolean;
  permissions?: string[];
  effectivePermissions?: string[];
  branchId?: number | null;
} = { id: 0, role: "admin", isActive: true };

let cookie: { sid: string } | undefined;
function buildApp(): Express {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use((req, _res, next) => {
    (req as any).user = currentUser;
    req.cookies = cookie ?? {};
    next();
  });
  app.use("/api", publicSigningRouter);
  app.use("/api", contractsRouter);
  return app;
}

const app = buildApp();

async function apiReq(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const fixture = path.startsWith("/api/contracts/") && method !== "GET" && currentUser.id
    ? await fixtureSession(currentUser) : null;
  cookie = fixture?.cookies;
  const server = http.createServer(app as unknown as (req: Request, res: unknown) => void);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("listen failed");
  const port = addr.port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, data: parsed };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fixture?.close();
    cookie = undefined;
  }
}

// ---------------------------------------------------------------------------
// Seeding helpers
// ---------------------------------------------------------------------------
const cleanupSignedContractIds: number[] = [];
const cleanupSessionIds: number[] = [];
const cleanupTemplateIds: number[] = [];
const cleanupAgentBranchLinks: Array<{ agentId: number; branchId: number }> = [];
const cleanupAgentIds: number[] = [];
const cleanupUserIds: number[] = [];
const cleanupBranchIds: number[] = [];

async function createBranch(suffix: string): Promise<number> {
  const [row] = await db.insert(branchesTable)
    .values({ name: `CSS_Branch_${RUN_ID}_${suffix}` })
    .returning({ id: branchesTable.id });
  cleanupBranchIds.push(row.id);
  return row.id;
}

async function createUser(role: string, branchId?: number | null): Promise<number> {
  const sfx = Math.random().toString(36).slice(2, 6);
  const [row] = await db.insert(usersTable)
    .values({
      email: `${RUN_ID}_${role}_${sfx}@css-test.local`,
      firstName: "CSS",
      lastName: `Test_${RUN_ID}`,
      role,
      isActive: true,
      branchId: branchId ?? null,
    })
    .returning({ id: usersTable.id });
  cleanupUserIds.push(row.id);
  return row.id;
}

async function createAgent(userId: number): Promise<number> {
  const [row] = await db.insert(agentsTable)
    .values({ userId, firstName: "CSS", lastName: `Agent_${RUN_ID}`, email: `agent_${RUN_ID}_${Math.random().toString(36).slice(2,5)}@css-test.local`, status: "active" })
    .returning({ id: agentsTable.id });
  cleanupAgentIds.push(row.id);
  return row.id;
}

async function linkAgentBranch(agentId: number, branchId: number): Promise<void> {
  await db.insert(agentBranchesTable).values({ agentId, branchId }).onConflictDoNothing();
  cleanupAgentBranchLinks.push({ agentId, branchId });
}

async function createTemplate(): Promise<number> {
  const [row] = await db.insert(contractTemplatesTable)
    .values({
      name: `CSS_Tpl_${RUN_ID}`,
      language: "en",
      entityType: "company",
      bodyHtml: "<p>Test contract {{signer_name}}</p>",
      signingPageConfig: { companySignatureDataUrl: TEST_COMPANY_SIGNATURE },
      isActive: true,
    })
    .returning({ id: contractTemplatesTable.id });
  cleanupTemplateIds.push(row.id);
  return row.id;
}

async function createSignedContract(opts: {
  sessionId: number;
  agentId?: number | null;
  templateId: number;
  signerEmail: string;
}): Promise<number> {
  const [row] = await db.insert(signedContractsTable)
    .values({
      signingSessionId: opts.sessionId,
      agentId: opts.agentId ?? null,
      templateId: opts.templateId,
      signerEmail: opts.signerEmail,
      pdfObjectKey: null,
      evidenceHash: null,
      signedAt: new Date(),
    })
    .returning({ id: signedContractsTable.id });
  cleanupSignedContractIds.push(row.id);
  return row.id;
}

async function createSession(opts: {
  templateId: number;
  agentId?: number | null;
  mode: "self_fill" | "admin_driven";
  signerEmail: string;
  expectedEmail?: string | null;
  status?: string;
}): Promise<{ id: number; rawToken: string }> {
  const { rawToken, tokenHash } = createSigningToken();
  const [row] = await db.insert(signingSessionsTable)
    .values({
      templateId: opts.templateId,
      agentId: opts.agentId ?? null,
      tokenHash,
      mode: opts.mode,
      status: (opts.status ?? (opts.mode === "self_fill" ? "intake_pending" : "review_pending")) as any,
      signerEmail: opts.signerEmail,
      expectedEmail: opts.expectedEmail !== undefined ? opts.expectedEmail : null,
      expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    })
    .returning({ id: signingSessionsTable.id });
  cleanupSessionIds.push(row.id);
  return { id: row.id, rawToken };
}

// ---------------------------------------------------------------------------
// ─── C1: self-fill email rebind lock ───────────────────────────────────────
// ---------------------------------------------------------------------------
test("C1-1: self_fill send-code — different email rejected (409) when expectedEmail set", async () => {
  const tplId = await createTemplate();
  const { rawToken } = await createSession({
    templateId: tplId,
    mode: "self_fill",
    signerEmail: "locked@example.com",
    expectedEmail: "locked@example.com",
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "attacker@evil.com",
  });
  assert.equal(r.status, 409, `Expected 409, got ${r.status}: ${JSON.stringify(r.data)}`);
  assert.equal((r.data as any)?.code, "email_mismatch");
});

test("C1-2: self_fill send-code — correct email reaches the disabled delivery fence when expectedEmail set", async () => {
  const tplId = await createTemplate();
  const { rawToken } = await createSession({
    templateId: tplId,
    mode: "self_fill",
    signerEmail: "locked@example.com",
    expectedEmail: "locked@example.com",
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "locked@example.com",
  });
  assertIdentityAcceptedDeliveryBlocked(r);
});

test("C1-3: self_fill send-code — case-insensitive match reaches the disabled delivery fence", async () => {
  const tplId = await createTemplate();
  const { rawToken } = await createSession({
    templateId: tplId,
    mode: "self_fill",
    signerEmail: "locked@example.com",
    expectedEmail: "locked@example.com",
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "LOCKED@example.com",
  });
  assertIdentityAcceptedDeliveryBlocked(r);
});

test("C1-4: self_fill verify-code — different email rejected (409)", async () => {
  const tplId = await createTemplate();
  const { rawToken, id: sessionId } = await createSession({
    templateId: tplId,
    mode: "self_fill",
    signerEmail: "locked@example.com",
    expectedEmail: "locked@example.com",
  });
  // Insert a dummy code directly so we can hit verify-code without needing real email
  const { hashToken } = await import("../src/lib/signingTokens.js");
  const tokenHash = hashToken(rawToken);
  const [codeRow] = await db.insert(emailVerificationCodesTable)
    .values({
      email: "attacker@evil.com",
      code: "999999",
      token: tokenHash,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    })
    .returning({ id: emailVerificationCodesTable.id });
  try {
    const r = await apiReq("POST", `/api/public/sign/${rawToken}/verify-code`, {
      email: "attacker@evil.com",
      code: "999999",
    });
    assert.equal(r.status, 409, `Expected 409, got ${r.status}: ${JSON.stringify(r.data)}`);
    assert.equal((r.data as any)?.code, "email_mismatch");
  } finally {
    await db.delete(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.id, codeRow.id));
  }
  void sessionId;
});

test("C1-5: self_fill with NO expectedEmail — valid email reaches the disabled delivery fence", async () => {
  const tplId = await createTemplate();
  const { rawToken } = await createSession({
    templateId: tplId,
    mode: "self_fill",
    signerEmail: "",
    expectedEmail: null,
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "anyone@example.com",
  });
  assertIdentityAcceptedDeliveryBlocked(r);
});

test("C1-6: admin_driven send-code — different email still rejected (403, unchanged)", async () => {
  const tplId = await createTemplate();
  const agentUserId = await createUser("agent");
  const agentId = await createAgent(agentUserId);
  const { rawToken } = await createSession({
    templateId: tplId,
    agentId,
    mode: "admin_driven",
    signerEmail: "agent@example.com",
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "other@example.com",
  });
  assert.equal(r.status, 403, `Expected 403, got ${r.status}: ${JSON.stringify(r.data)}`);
});

test("C1-7: admin_driven send-code — correct email reaches the disabled delivery fence", async () => {
  const tplId = await createTemplate();
  const agentUserId = await createUser("agent");
  const agentId = await createAgent(agentUserId);
  const { rawToken } = await createSession({
    templateId: tplId,
    agentId,
    mode: "admin_driven",
    signerEmail: "agent@example.com",
  });
  const r = await apiReq("POST", `/api/public/sign/${rawToken}/send-code`, {
    email: "agent@example.com",
  });
  assertIdentityAcceptedDeliveryBlocked(r);
});

// ---------------------------------------------------------------------------
// ─── C2: branch scope on contracts list endpoints (regression guard) ────────
// ---------------------------------------------------------------------------
test("C2-1: GET /contracts/sessions — branch-limited manager sees only own branch", async () => {
  const tplId = await createTemplate();
  const branchA = await createBranch("A");
  const branchB = await createBranch("B");
  const managerUserId = await createUser("manager", branchA);
  const agentAUserId = await createUser("agent");
  const agentBUserId = await createUser("agent");
  const agentA = await createAgent(agentAUserId);
  const agentB = await createAgent(agentBUserId);
  await linkAgentBranch(agentA, branchA);
  await linkAgentBranch(agentB, branchB);

  // Session for agentA (branchA) — manager should see this
  const { id: sessA } = await createSession({ templateId: tplId, agentId: agentA, mode: "admin_driven", signerEmail: "a@ex.com" });
  // Session for agentB (branchB) — manager should NOT see this
  const { id: sessB } = await createSession({ templateId: tplId, agentId: agentB, mode: "admin_driven", signerEmail: "b@ex.com" });

  currentUser = { id: managerUserId, role: "manager", isActive: true, permissions: ["contracts.view"], branchId: branchA };
  const r = await apiReq("GET", "/api/contracts/sessions");
  assert.equal(r.status, 200);
  const ids = ((r.data as any)?.data ?? []).map((s: any) => s.id) as number[];
  assert.ok(ids.includes(sessA), `BranchA session ${sessA} should be visible`);
  assert.ok(!ids.includes(sessB), `BranchB session ${sessB} should NOT be visible`);
});

test("C2-2: GET /contracts/sessions — super_admin sees all branches", async () => {
  const tplId = await createTemplate();
  const branchC = await createBranch("C");
  const branchD = await createBranch("D");
  const agentCUserId = await createUser("agent");
  const agentDUserId = await createUser("agent");
  const agentC = await createAgent(agentCUserId);
  const agentD = await createAgent(agentDUserId);
  await linkAgentBranch(agentC, branchC);
  await linkAgentBranch(agentD, branchD);

  const { id: sessC } = await createSession({ templateId: tplId, agentId: agentC, mode: "admin_driven", signerEmail: "c@ex.com" });
  const { id: sessD } = await createSession({ templateId: tplId, agentId: agentD, mode: "admin_driven", signerEmail: "d@ex.com" });

  const saUserId = await createUser("super_admin");
  currentUser = { id: saUserId, role: "super_admin", isActive: true, permissions: ["contracts.view"] };
  const r = await apiReq("GET", "/api/contracts/sessions");
  assert.equal(r.status, 200);
  const ids = ((r.data as any)?.data ?? []).map((s: any) => s.id) as number[];
  assert.ok(ids.includes(sessC), `BranchC session should be visible to super_admin`);
  assert.ok(ids.includes(sessD), `BranchD session should be visible to super_admin`);
});

test("C2-3: DELETE /contracts/sessions/:id on cross-branch session → 403", async () => {
  const tplId = await createTemplate();
  const branchE = await createBranch("E");
  const branchF = await createBranch("F");
  const managerUserId = await createUser("manager", branchE);
  const agentFUserId = await createUser("agent");
  const agentF = await createAgent(agentFUserId);
  await linkAgentBranch(agentF, branchF);

  const { id: sessF } = await createSession({ templateId: tplId, agentId: agentF, mode: "admin_driven", signerEmail: "f@ex.com" });

  currentUser = { id: managerUserId, role: "manager", isActive: true, permissions: ["contracts.manage"], branchId: branchE };
  const r = await apiReq("DELETE", `/api/contracts/sessions/${sessF}`);
  assert.equal(r.status, 403, `Expected 403 cross-branch delete, got ${r.status}: ${JSON.stringify(r.data)}`);
});

test("C2-4: GET /contracts/signed — branch-limited manager sees only own branch", async () => {
  const tplId = await createTemplate();
  const branchG = await createBranch("G");
  const branchH = await createBranch("H");
  const managerUserId = await createUser("manager", branchG);
  const agentGUserId = await createUser("agent");
  const agentHUserId = await createUser("agent");
  const agentG = await createAgent(agentGUserId);
  const agentH = await createAgent(agentHUserId);
  await linkAgentBranch(agentG, branchG);
  await linkAgentBranch(agentH, branchH);

  const { id: sessG } = await createSession({ templateId: tplId, agentId: agentG, mode: "admin_driven", signerEmail: "g@ex.com", status: "signed" });
  const { id: sessH } = await createSession({ templateId: tplId, agentId: agentH, mode: "admin_driven", signerEmail: "h@ex.com", status: "signed" });
  const scG = await createSignedContract({ sessionId: sessG, agentId: agentG, templateId: tplId, signerEmail: "g@ex.com" });
  const scH = await createSignedContract({ sessionId: sessH, agentId: agentH, templateId: tplId, signerEmail: "h@ex.com" });

  currentUser = { id: managerUserId, role: "manager", isActive: true, permissions: ["contracts.view"], branchId: branchG };
  const r = await apiReq("GET", "/api/contracts/signed");
  assert.equal(r.status, 200);
  const ids = ((r.data as any)?.data ?? []).map((s: any) => s.id) as number[];
  assert.ok(ids.includes(scG), `BranchG signed contract ${scG} should be visible`);
  assert.ok(!ids.includes(scH), `BranchH signed contract ${scH} should NOT be visible`);

  // A valid package is necessary but cannot widen the manager's branch.
  const recover = (id: number) => apiReq("POST", `/api/contracts/signed/${id}/regenerate`);
  currentUser.effectivePermissions = ["contracts.view"];
  assert.equal((await recover(scG)).status, 403);
  currentUser.effectivePermissions = ["contracts.manage"];
  assert.equal((await recover(scH)).status, 403);
  const previous = process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED;
  const jobs = process.env.BACKGROUND_JOBS_ENABLED;
  try {
    process.env.BACKGROUND_JOBS_ENABLED = "false";
    process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED = "false";
    assert.equal((await recover(scG)).status, 503);
    process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED = "true";
    assert.equal((await recover(scG)).status, 202);
    const [current] = await db.select().from(signedContractsTable).where(eq(signedContractsTable.id, scG));
    assert.equal(current.emailedAt, null);
    assert.equal(current.deliveryRequestedAt, null);
    assert.equal(current.pdfObjectKey, null);
    assert.equal(current.evidenceHash, null);
  } finally {
    if (previous === undefined) delete process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED;
    else process.env.SIGNED_CONTRACT_PDF_WORKER_ENABLED = previous;
    if (jobs === undefined) delete process.env.BACKGROUND_JOBS_ENABLED;
    else process.env.BACKGROUND_JOBS_ENABLED = jobs;
  }
});

test("C2-5: GET /contracts/signed/:id/pdf — cross-branch signed contract → 403", async () => {
  const tplId = await createTemplate();
  const branchI = await createBranch("I");
  const branchJ = await createBranch("J");
  const managerUserId = await createUser("manager", branchI);
  const agentJUserId = await createUser("agent");
  const agentJ = await createAgent(agentJUserId);
  await linkAgentBranch(agentJ, branchJ);

  const { id: sessJ } = await createSession({ templateId: tplId, agentId: agentJ, mode: "admin_driven", signerEmail: "j@ex.com", status: "signed" });
  const scJ = await createSignedContract({ sessionId: sessJ, agentId: agentJ, templateId: tplId, signerEmail: "j@ex.com" });

  currentUser = { id: managerUserId, role: "manager", isActive: true, permissions: ["contracts.view"], branchId: branchI };
  const r = await apiReq("GET", `/api/contracts/signed/${scJ}/pdf`);
  assert.equal(r.status, 403, `Expected 403 for cross-branch PDF download, got ${r.status}: ${JSON.stringify(r.data)}`);
});

// ---------------------------------------------------------------------------
// ─── C3: admin-driven sends may be associated or standalone ────────────────
// ---------------------------------------------------------------------------
test("C3-1: admin-send creates a standalone contract without an agent or company", async () => {
  const tplId = await createTemplate();
  const adminUserId = await createUser("super_admin");
  currentUser = {
    id: adminUserId,
    role: "super_admin",
    isActive: true,
    permissions: ["contracts.manage"],
  };

  const r = await apiReq("POST", "/api/contracts/admin-send", {
    signerName: "Standalone Signer",
    signerEmail: "standalone@example.com",
    templateId: tplId,
    expiryDays: 21,
  });
  assert.equal(r.status, 201, `Expected 201 standalone send, got ${r.status}: ${JSON.stringify(r.data)}`);
  const sessionId = Number((r.data as any)?.data?.sessionId);
  assert.ok(sessionId > 0, "standalone send returns a session id");
  cleanupSessionIds.push(sessionId);

  const [row] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, sessionId));
  assert.equal(row.agentId, null);
  assert.equal(row.subjectType, null);
  assert.equal(row.subjectId, null);
  assert.equal(row.signerEmail, "standalone@example.com");
  assert.equal(row.signerName, "Standalone Signer");
  assert.equal(row.mode, "admin_driven");
});

test("C3-2: admin-send can associate an agent and use its stored identity", async () => {
  const tplId = await createTemplate();
  const adminUserId = await createUser("super_admin");
  const agentUserId = await createUser("agent");
  const agentId = await createAgent(agentUserId);
  currentUser = {
    id: adminUserId,
    role: "super_admin",
    isActive: true,
    permissions: ["contracts.manage"],
  };

  const r = await apiReq("POST", "/api/contracts/admin-send", {
    templateId: tplId,
    subjectType: "agent",
    subjectId: agentId,
    subjectLabel: "Linked Test Agency",
  });
  assert.equal(r.status, 201, `Expected 201 linked send, got ${r.status}: ${JSON.stringify(r.data)}`);
  const sessionId = Number((r.data as any)?.data?.sessionId);
  assert.ok(sessionId > 0, "linked send returns a session id");
  cleanupSessionIds.push(sessionId);

  const [row] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, sessionId));
  assert.equal(row.agentId, agentId);
  assert.equal(row.subjectType, "agent");
  assert.equal(row.subjectId, agentId);
  assert.equal(row.subjectLabel, "Linked Test Agency");
  assert.match(row.signerEmail, /@css-test\.local$/);
});

// ---------------------------------------------------------------------------
// Standalone sessions and link lifetime
// ---------------------------------------------------------------------------
test("standalone signing requests are creator-only, mode-specific and free of secrets", async () => {
  const templateId = await createTemplate();
  const owner = await createUser("manager", await createBranch("owner"));
  const other = await createUser("manager", await createBranch("other"));
  const signerEmail = "scope@example.test";
  const editable = await createSession({ templateId, mode: "self_fill", signerEmail });
  const signed = await createSession({ templateId, mode: "admin_driven", signerEmail, status: "signed" });
  const doc = await createSignedContract({ sessionId: signed.id, templateId, signerEmail });
  await db.update(signingSessionsTable).set({ createdByUserId: owner })
    .where(inArray(signingSessionsTable.id, [editable.id, signed.id]));
  const grants = ["contracts.view", "contracts.manage", "self_fill_links.view", "self_fill_links.manage"];
  const sessionPath = "/api/contracts/sessions/" + editable.id;
  const ids = async (path: string) => {
    const r = await apiReq("GET", path);
    assert.equal(r.status, 200);
    return (r.data as {data:{id:number}[]}).data.map(x => x.id);
  };
  currentUser = { id: other, role: "manager", isActive: true, effectivePermissions: grants };
  assert.ok(!(await ids("/api/contracts/sessions?mode=self_fill")).includes(editable.id));
  assert.ok(!(await ids("/api/contracts/signed")).includes(doc));
  for (const [method,path] of [["PATCH",sessionPath],["DELETE",sessionPath],["POST",sessionPath+"/resend"],
    ["POST",sessionPath+"/remind"],["POST",sessionPath+"/revoke"],["GET","/api/contracts/signed/"+doc+"/pdf"],
    ["POST","/api/contracts/signed/"+doc+"/regenerate"],["POST","/api/contracts/signed/"+doc+"/repair-pdf"]] as const) {
    assert.equal((await apiReq(method,path, method === "GET" ? undefined : {reason:"Synthetic scope check"})).status,403);
  }
  currentUser = { ...currentUser, id: owner, effectivePermissions: ["contracts.view"] };
  assert.ok(!(await ids("/api/contracts/sessions")).includes(editable.id));
  assert.equal((await apiReq("GET","/api/contracts/sessions?mode=self_fill")).status,403);
  assert.equal((await apiReq("GET","/api/contracts/sessions?mode=invalid")).status,400);
  const list = await apiReq("GET","/api/contracts/signed");
  const record = (list.data as any).data.find((r:any) => r.id === doc);
  assert.ok(record);
  for (const k of ["signatureImageBase64","signatureImageObjectKey","signerIp","signerUserAgent"]) assert.ok(!(k in record));
  currentUser.effectivePermissions = grants;
  const [persisted] = await db.select().from(usersTable).where(eq(usersTable.id, owner));
  currentUser.branchId = persisted.branchId;
  await db.update(usersTable).set({ permissionOverrides: { "self_fill_links.manage": false } }).where(eq(usersTable.id, owner));
  assert.equal((await apiReq("PATCH",sessionPath,{signerName:"Stale"})).status,403);
  await db.update(usersTable).set({ permissionOverrides: { "self_fill_links.manage": true } }).where(eq(usersTable.id, owner));
  assert.ok((await ids("/api/contracts/sessions?mode=self_fill")).includes(editable.id));
  const updated = await apiReq("PATCH",sessionPath,{signerName:"Test"});
  assert.equal(updated.status,200);
  assert.ok(!("tokenHash" in (updated.data as any).data));
  const foreign = await createAgent(await createUser("agent"));
  assert.equal((await apiReq("PATCH",sessionPath,{subjectType:"agent",subjectId:foreign})).status,403);
  assert.equal((await apiReq("POST",sessionPath+"/revoke")).status,200);
  assert.equal((await apiReq("PATCH",sessionPath,{signerName:"Reopen"})).status,409);
});

test("an expired public URL cannot reopen a signed page, preview or PDF", async () => {
  const templateId = await createTemplate();
  const signerEmail = "expired@example.test";
  const signed = await createSession({ templateId, mode: "admin_driven", signerEmail, status: "signed" });
  await createSignedContract({ sessionId: signed.id, templateId, signerEmail });
  const url = "/api/public/sign/" + signed.rawToken;
  assert.equal((await apiReq("GET", url + "/pdf")).status, 202);
  for (const key of ["/objects/uploads/other.pdf", "/objects/signed-contracts/abc-contract-0.pdf"]) {
    await db.update(signedContractsTable).set({ pdfObjectKey: key }).where(eq(signedContractsTable.signingSessionId, signed.id));
    assert.equal((await apiReq("GET", url + "/pdf")).status, 404);
  }
  await db.update(signingSessionsTable).set({ expiresAt: new Date(Date.now() - 60000) })
    .where(eq(signingSessionsTable.id, signed.id));
  for (const suffix of ["", "/preview", "/preview.html", "/pdf"]) {
    assert.equal((await apiReq("GET", url + suffix)).status, 410);
  }
  const [row] = await db.select({status:signingSessionsTable.status}).from(signingSessionsTable)
    .where(eq(signingSessionsTable.id, signed.id));
  assert.equal(row.status, "signed");
});

test("changing the recipient retires the previous URL and cannot transfer saved intake", async () => {
  const templateId = await createTemplate();
  const owner = await createUser("super_admin");
  currentUser = {id:owner, role:"super_admin", isActive:true};
  const item = await createSession({templateId, mode:"self_fill", signerEmail:"first@example.test"});
  const path = "/api/contracts/sessions/" + item.id;
  const changed = await apiReq("PATCH", path, {signerEmail:"next@example.test"});
  assert.equal(changed.status, 200);
  assert.equal((changed.data as any).resendRequired, true);
  assert.equal((await apiReq("GET","/api/public/sign/" + item.rawToken)).status, 404);
  await db.update(signingSessionsTable).set({intakeData:{fullName:"Synthetic"}})
    .where(eq(signingSessionsTable.id,item.id));
  assert.equal((await apiReq("PATCH", path, {signerEmail:"third@example.test"})).status, 409);
  const [saved] = await db.select({email:signingSessionsTable.signerEmail}).from(signingSessionsTable)
    .where(eq(signingSessionsTable.id,item.id));
  assert.equal(saved.email, "next@example.test");
});

test("changing the subject retires a link and cannot transfer existing intake", async () => {
  const templateId = await createTemplate();
  const branchId = await createBranch("transfer");
  const first = await createAgent(await createUser("agent", branchId));
  const second = await createAgent(await createUser("agent", branchId));
  await linkAgentBranch(first, branchId);
  await linkAgentBranch(second, branchId);
  currentUser = { id: await createUser("super_admin"), role: "super_admin", isActive: true };
  const item = await createSession({ templateId, mode: "self_fill", signerEmail: "subject@example.test" });
  const path = "/api/contracts/sessions/" + item.id;
  const changed = await apiReq("PATCH", path, { subjectType: "agent", subjectId: first });
  assert.equal(changed.status, 200);
  assert.equal((changed.data as any).resendRequired, true);
  assert.equal((await apiReq("GET", "/api/public/sign/" + item.rawToken)).status, 404);
  const label = await apiReq("PATCH", path, { subjectLabel: "Same agency" });
  assert.equal(label.status, 200);
  assert.equal((label.data as any).resendRequired, false);
  await db.update(signingSessionsTable).set({ intakeData: { fullName: "Synthetic" } })
    .where(eq(signingSessionsTable.id, item.id));
  assert.equal((await apiReq("PATCH", path, { subjectId: second })).status, 409);
  assert.equal((await apiReq("PATCH", path, { subjectType: null, subjectId: null })).status, 409);
  const [saved] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id, item.id));
  assert.equal(saved.subjectType, "agent");
  assert.equal(saved.subjectId, first);
  assert.equal(saved.subjectLabel, "Same agency");
});

test("invalid self-fill recipients and malformed subjects never create a session", async () => {
  const templateId = await createTemplate();
  currentUser = { id: await createUser("super_admin"), role: "super_admin", isActive: true };
  for (const input of [
    { signerEmail: "not-an-email" }, { signerEmail: ["other@example.test"] },
    { subjectType: "agent", subjectId: true }, { subjectId: 4 }, { subjectType: "other", subjectId: 4 },
  ]) {
    assert.equal((await apiReq("POST", "/api/contracts/self-fill-link", { templateId, ...input })).status, 400);
  }
  const rows = await db.select({ id: signingSessionsTable.id }).from(signingSessionsTable)
    .where(eq(signingSessionsTable.templateId, templateId));
  assert.equal(rows.length, 0);
});

test("only one concurrent code confirmation can succeed and the confirmed recipient is locked", async () => {
  const templateId = await createTemplate();
  const email = "concurrent@example.test";
  const item = await createSession({templateId, mode:"self_fill", signerEmail:email});
  const {hashToken} = await import("../src/lib/signingTokens.js");
  const token = hashToken(item.rawToken);
  const code = "912385";
  await db.insert(emailVerificationCodesTable).values({email,code,token,expiresAt:new Date(Date.now()+60000)});
  try {
    const verify = () => apiReq("POST","/api/public/sign/"+item.rawToken+"/verify-code",{email,code});
    const results = await Promise.all([verify(),verify()]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
    const owner = await createUser("super_admin");
    currentUser = {id:owner,role:"super_admin",isActive:true};
    const path = "/api/contracts/sessions/" + item.id;
    assert.equal((await apiReq("PATCH",path,{signerEmail:"other@example.test"})).status,409);
    assert.equal((await apiReq("PATCH",path,{signerEmail:email})).status,200);
    const [row] = await db.select().from(signingSessionsTable).where(eq(signingSessionsTable.id,item.id));
    assert.equal(row.verifiedEmail,email);
    assert.equal(row.tokenHash,token);
  } finally {
    await db.delete(emailVerificationCodesTable).where(eq(emailVerificationCodesTable.token,token));
  }
});

after(async () => {
  try {
    if (cleanupSignedContractIds.length) {
      await db.delete(signedContractsTable).where(inArray(signedContractsTable.id, cleanupSignedContractIds));
    }
    if (cleanupSessionIds.length) {
      await db.delete(signingSessionsTable).where(inArray(signingSessionsTable.id, cleanupSessionIds));
    }
    if (cleanupTemplateIds.length) {
      await db.delete(contractTemplatesTable).where(inArray(contractTemplatesTable.id, cleanupTemplateIds));
    }
    for (const { agentId, branchId } of cleanupAgentBranchLinks) {
      await db.delete(agentBranchesTable).where(and(eq(agentBranchesTable.agentId, agentId), eq(agentBranchesTable.branchId, branchId)));
    }
    if (cleanupAgentIds.length) {
      await db.delete(agentsTable).where(inArray(agentsTable.id, cleanupAgentIds));
    }
    if (cleanupUserIds.length) {
      await db.delete(usersTable).where(inArray(usersTable.id, cleanupUserIds));
    }
    if (cleanupBranchIds.length) {
      await db.delete(branchesTable).where(inArray(branchesTable.id, cleanupBranchIds));
    }
  } catch (err) {
    console.error("[cleanup] error:", err);
    process.exitCode = 1;
  } finally {
    // Imported application modules keep timers alive. Exit only after the
    // asynchronous teardown finishes; the previous early after() hook raced
    // this cleanup and left fixtures in the developer database.
    setImmediate(() => process.exit(process.exitCode ?? 0));
  }
});
