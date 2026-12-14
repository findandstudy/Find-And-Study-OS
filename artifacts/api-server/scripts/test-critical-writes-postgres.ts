import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import express from "express";
import { fixtureSession } from "./privileged-write-fixture";

test("critical writes and session binding on isolated PostgreSQL", { timeout: 60000 }, async t => {
  // Verifies the disposable database identity and outbound switches before seeding.
  const owner = await fixtureSession();
  const other = await fixtureSession();
  const { db, pool, branchesTable, usersTable, sessionsTable, universitiesTable, programsTable, studentsTable,
    catalogOptionsTable, degreeDocumentRequirementsTable: degrees, programDocumentRequirementsTable: programs,
    contractTemplatesTable: templates } = await import("@workspace/db");
  const auth = await import("../src/lib/replitAuth");
  const { authMiddleware } = await import("../src/middlewares/authMiddleware");
  const run = randomUUID();
  const [uni] = await db.insert(universitiesTable).values({ name: run, country: "Turkey" }).returning();
  const [program] = await db.insert(programsTable).values({ name: run, universityId: uni.id, degree: "TEST", currency: "USD" }).returning();
  const [degree] = await db.insert(catalogOptionsTable).values({ category: "degree", value: run }).returning();
  const [branch] = await db.insert(branchesTable).values({ name: "TEST "+run }).returning();
  const [student] = await db.insert(studentsTable).values({ branchId: branch.id, firstName: "Test", lastName: run, email: run + "@example.invalid" }).returning();
  const key = run.slice(0, 12);
  for (const suffix of ["a", "b", "inactive"]) {
    await db.insert(catalogOptionsTable).values({ category: "documents", value: key + suffix, isActive: suffix !== "inactive" });
  }
  const app = express();
  app.use(express.json());
  let cookie = owner.cookies.sid;
  let actor = owner.user;
  app.use((req, res, next) => {
    req.cookies = { sid: cookie };
    if (req.path === "/identity") return authMiddleware(req, res, next);
    // Simulate permissions captured at request entry before a concurrent revocation.
    req.user = { ...actor, effectivePermissions: ["catalog.edit", "students.edit", "documents.view",
      "settings.view", "settings.edit", "contract_templates.manage", "contract_templates.view",
      "company_contracts.manage", "university_contracts.manage"] } as any;
    next();
  });
  app.all("/identity", (req, res) => { res.sendStatus(req.user ? 200 : 401); });
  for (const route of ["programDocumentRequirements", "degreeDocumentRequirements", "companyContracts", "universityContracts",
    "portalProgramFallbacks", "portalUniversityExclusions", "contractTemplates", "contractBrands", "integrations",
    "channelAccounts", "studentVerifiedSat"]) app.use("/api", (await import("../src/routes/" + route)).default);
  app.use((_e: unknown, _r: express.Request, res: express.Response, _next: express.NextFunction) => res.sendStatus(500));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + (path === "/identity" ? "" : "/api") + path,
      { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const docPath = "/programs/" + program.id + "/document-requirements";
  const degreePath = "/catalog-options/" + degree.id + "/document-requirements";
  const doc = (suffix: string) => ({ documentType: key + suffix, mandatory: true });
  const template = { name: run, bodyHtml: "<p>Terms</p>" };
  try {
    for (const path of [docPath, degreePath]) await t.test("safe full replacement " + path, async () => {
      const read = async () => (path === docPath
        ? await db.select().from(programs).where(eq(programs.programId, program.id))
        : await db.select().from(degrees).where(eq(degrees.catalogOptionId, degree.id))).map(r => r.documentType);
      const put = async (...requirements: unknown[]) => (await call("PUT", path, { requirements })).status;
      assert.equal(await put(doc("a")), 200);
      for (const bad of [doc("a"), doc("missing"), doc("inactive"), {}, null, { ...doc("b"), mandatory: "false" }]) {
        assert.equal(await put(doc("a"), bad), 400);
        assert.deepEqual(await read(), [key + "a"]);
      }
      cookie = other.cookies.sid;
      try { assert.equal(await put(), 403); } finally { cookie = owner.cookies.sid; }
      assert.deepEqual(await read(), [key + "a"]);
      assert.deepEqual(await Promise.all([put(doc("a")), put(doc("b"))]), [200, 200]);
      const after = await read();
      assert.equal(after.length, 1);
      assert.ok([key + "a", key + "b"].includes(after[0]));
      assert.equal(await put(), 200);
      assert.deepEqual(await read(), []);
    });

    const writes: [string, string, unknown][] = [
      ["POST", "/company-contracts", { companyName: "Synthetic", country: "Turkey" }],
      ["POST", "/university-contracts", { universityId: uni.id }],
      ["POST", "/contract-brands", { key: "qa" + key, name: "Synthetic" }],
      ["POST", "/contract-templates", template],
      ["POST", "/portal-program-fallbacks", { universityKey: "topkapi", sourceProgramId: 10, fallbackProgramIds: [20] }],
      ["POST", "/portal-automation/university-exclusions", { universityKey: "topkapi", nationality: "Testland" }],
      ["PUT", "/integrations/custom", { name: "Custom", category: "communication", config: {}, isEnabled: false }],
      ["POST", "/channel-accounts", { channel: "telegram", displayName: "Test", config: { botToken: "123456789:synthetic_BOT_token_0123456789" } }],
      ["POST", "/students/" + student.id + "/sat-score/revoke", { expectedVersion: new Date().toISOString() }],
    ];
    for (const [method, path, body] of writes) await t.test("mismatched session denied " + path, async () => {
      cookie = other.cookies.sid;
      try { assert.equal((await call(method, path, body)).status, 403); } finally { cookie = owner.cookies.sid; }
    });

    await t.test("revoked grants beat stale claims with a valid cookie", async () => {
      const [admin] = await db.insert(usersTable).values({ role: "admin", branchId: branch.id, isActive: true,
        email: "admin-" + run + "@example.invalid", permissionOverrides: { "catalog.edit": false, "students.edit": false,
          "contract_templates.manage": false, "settings.edit": false } }).returning();
      const limited = await fixtureSession(admin);
      actor = limited.user;
      cookie = limited.cookies.sid;
      try {
        assert.equal((await call("PUT", docPath, { requirements: [doc("a")] })).status, 403);
        assert.equal((await call("POST", "/contract-templates", template)).status, 403);
        assert.equal((await call(...writes[5])).status, 403);
        assert.equal((await call(...writes[8])).status, 403);
      } finally { cookie = owner.cookies.sid; actor = owner.user; await limited.close(); }
    });

    await t.test("an authorized administrator can create and deactivate a brand", async () => {
      const created = await call(...writes[2]);
      assert.equal(created.status, 201);
      assert.equal((await call("DELETE", "/contract-brands/" + JSON.parse(created.text).data.id)).status, 200);
    });

    await t.test("published content is immutable and signature data stays private", async () => {
      const created = await call("POST", "/contract-templates", template);
      assert.equal(created.status, 201);
      const id = JSON.parse(created.text).data.id;
      const path = "/contract-templates/" + id;
      const marker = "data:image/png;base64," + Buffer.from(run).toString("base64");
      await db.update(templates).set({ publicationStatus: "published",
        signingPageConfig: { companySignatureDataUrl: marker } }).where(eq(templates.id, id));
      const response = await call("GET", path);
      assert.equal(response.status, 200);
      assert.ok(!response.text.includes(marker));
      assert.ok(!(await call("GET", "/contract-templates")).text.includes(marker));
      assert.equal((await call("PATCH", path, { bodyHtml: "<p>New</p>" })).status, 409);
      const [row] = await db.select().from(templates).where(eq(templates.id, id));
      assert.equal(row.bodyHtml, template.bodyHtml);
    });

    await t.test("expiry claims stop at renewal or reassignment and separate active recipients from old queued mail", async () => {
      const { companyContractsTable: company, universityContractsTable: university,
        notificationRulesTable: rules, agentsTable: agencies } = await import("@workspace/db");
      const { sql } = await import("drizzle-orm");
      const { claimCompanyExpiryNotice: claimCompany } = await import("../src/lib/companyContractChecker");
      const { claimUniversityExpiryNotice: claimUniversity } = await import("../src/lib/universityContractChecker");
      const { canReceiveContractNotice, canReceiveAgencyExpiry } = await import("../src/lib/sensitiveRecordAccess");
      const { expiryNoticeKey } = await import("../src/lib/contractNoticeDelivery");
      const { contractQueuePayloadAllowed: allowed } = await import("../src/lib/contractQueueRollout");
      const now = new Date(), expiryDate = new Date(now.getTime() + 6.5 * 86400000);
      const [record] = await db.insert(company).values({ companyName:run, uploadedByUserId: owner.user.id, expiryDate })
        .returning({ id:company.id, expiryDate:company.expiryDate, revision:sql<string>`xmin::text` });
      assert.equal(await claimCompany(record, "expiryNoticeSentAt", now), false);
      const race = await Promise.all([claimCompany(record,"lastWarning7SentAt",now),claimCompany(record,"lastWarning7SentAt",now)]);
      assert.deepEqual(race.sort(), [false,true]);
      const [institution] = await db.insert(university).values({universityId:uni.id, country:"Turkey", expiryDate})
        .returning({id:university.id, expiryDate:university.expiryDate, revision:sql<string>`xmin::text`});
      const [fresh] = await db.update(university).set({assignedUserIds:[other.user.id]}).where(eq(university.id,institution.id))
        .returning({id:university.id, expiryDate:university.expiryDate, revision:sql<string>`xmin::text`});
      assert.equal(await claimUniversity(institution, "lastWarning7SentAt", now),false);
      assert.equal(await claimUniversity(fresh, "lastWarning7SentAt", now),true);
      const [renewed] = await db.update(university).set({expiryDate:new Date(now.getTime()+30*86400000)}).where(eq(university.id,institution.id))
        .returning({id:university.id, expiryDate:university.expiryDate, revision:sql<string>`xmin::text`});
      await db.update(university).set({deletedAt:now}).where(eq(university.id,renewed.id));
      assert.equal(await claimUniversity(renewed,"lastWarning30SentAt",now),false);

      const email = randomUUID()+"@example.invalid";
      const [actor] = await db.insert(usersTable).values({email,role:"super_admin",isActive:true,emailVerified:true}).returning();
      const event = "company_contract.expiring";
      const rule = {event, name:run, channels:["email"],recipientType:"specific",isActive:true};
      const [original] = await db.select().from(rules).where(eq(rules.event,event));
      await db.insert(rules).values(rule).onConflictDoUpdate({target:rules.event,set:rule});
      try {
        const data = {contractId:record.id,expiryDate:expiryDate.toISOString(),expiryNoticeVersion:1,threshold:7};
        const notice = expiryNoticeKey({event,data},actor.id)!;
        assert.ok(notice);
        assert.equal(await allowed(notice,email,undefined),true);
        assert.equal(await allowed(notice,run+"@example.invalid",undefined),false);
        await db.update(usersTable).set({role:"student"}).where(eq(usersTable.id,actor.id));
        assert.equal(await allowed(notice,email,undefined),false);
        await db.update(usersTable).set({role:"super_admin"}).where(eq(usersTable.id,actor.id));
        await db.update(company).set({expiryDate:new Date(now.getTime()+30*86400000)}).where(eq(company.id,record.id));
        assert.equal(await allowed(notice,email,undefined),false);
        assert.equal(await canReceiveContractNotice(actor,event,record.id,data),false);
      } finally {
        if (original) await db.update(rules).set(original).where(eq(rules.event,event));
        else await db.delete(rules).where(eq(rules.event,event));
      }
      const [agencyUser] = await db.insert(usersTable).values({email:randomUUID()+"@example.invalid",role:"agent"}).returning();
      const [agency] = await db.insert(agencies).values({firstName:"TEST",lastName:run,userId:agencyUser.id,
        status:"active",contractEndDate:expiryDate}).returning();
      const binding = {agentId:agency.id,contractEndDate:expiryDate.toISOString()};
      assert.equal(await canReceiveAgencyExpiry(agencyUser,binding),true);
      await db.update(agencies).set({userId:null}).where(eq(agencies.id,agency.id));
      assert.equal(await canReceiveAgencyExpiry(agencyUser,binding),false);
    });

    await t.test("only the linked provisional agency can be restricted and an expired grant cannot be mailed twice", async () => {
      const { agentApplicationsTable: applications, agentsTable: agencies, signingSessionsTable: signing,
        auditLogsTable: audits } = await import("@workspace/db");
      const { claimAgencyReminder, currentAgencyReminder, restrictExpiredAgentApplications: restrict } =
        await import("../src/lib/contractChecker");
      const { contractQueuePayloadAllowed: allowed } = await import("../src/lib/contractQueueRollout");
      const email = randomUUID()+"@example.invalid";
      const [user] = await db.insert(usersTable).values({email, role:"agent",isActive:true,emailVerified:true}).returning();
      const [agency] = await db.insert(agencies).values({firstName:"TEST",lastName:run,userId:user.id,email,
        status:"provisional",accessTier:"provisional"}).returning();
      const [template] = await db.insert(templates).values({name:run}).returning();
      const now = new Date(), deadline = new Date(Date.now()+2*86400000);
      const [application] = await db.insert(applications).values({
        referenceCode:randomUUID(), accessTokenHash:randomUUID(), status:"awaiting_signature",
        firstName:"TEST",lastName:run,email,emailVerifiedAt:now,entityType:"company",preferredLanguage:"en",
        contractTemplateId:template.id,contractDataHash:randomUUID(),consentedAt:now,
        provisionalAgentId:agency.id,provisionalUserId:user.id,contractDeadlineAt:deadline,portalAccessStatus:"contract_pending",
      }).returning();
      const [session] = await db.insert(signing).values({agentId:agency.id,templateId:template.id,signerEmail:email,
        tokenHash:randomUUID(),expiresAt:deadline,subjectType:"agent_application",subjectId:application.id,
        status:"review_pending",isPrimaryOnboarding:true}).returning();
      const where = eq(applications.id,application.id), owns = eq(agencies.id,agency.id), linked = eq(signing.id,session.id);
      await db.update(applications).set({signingSessionId:session.id}).where(where);
      const claims = await Promise.all([claimAgencyReminder(application.id),claimAgencyReminder(application.id)]);
      assert.equal(claims.filter(Boolean).length,1);
      const claim = claims.find(Boolean)!;
      assert.equal(await currentAgencyReminder(claim),true);
      const key = ["expiry","application",application.id,user.id,session.id,claim.now.getTime(),claim.threshold].join(":");
      assert.equal(await allowed(key,email,undefined),true);
      assert.equal(await allowed(key,run+"@example.invalid",undefined),false);
      const expired = new Date(Date.now()-120000);
      await db.update(applications).set({contractDeadlineAt:expired}).where(where);
      assert.equal(await currentAgencyReminder(claim),false);
      assert.equal(await allowed(key,email,undefined),false);
      const access = async () => (await db.select().from(applications).where(where))[0].portalAccessStatus;
      await restrict();
      assert.equal(await access(),"contract_pending"); // renewed session
      await db.update(signing).set({expiresAt:expired,status:"signed",signedAt:now}).where(linked);
      await restrict();
      assert.equal(await access(),"contract_pending");
      await db.update(signing).set({signedAt:null,status:"expired"}).where(linked);
      await db.update(agencies).set({accessTier:"full",status:"active"}).where(owns);
      await restrict();
      assert.equal(await access(),"contract_pending");
      await db.update(agencies).set({accessTier:"provisional",status:"provisional"}).where(owns);
      const sid = await auth.createSession({user:user as any,access_token:"fixture"},user.id);
      await Promise.all([restrict(),restrict()]);
      assert.equal(await access(),"restricted");
      assert.equal((await db.select().from(agencies).where(owns))[0].accessTier,"restricted");
      assert.equal(await auth.getSession(sid),null);
      assert.equal((await db.select().from(audits).where(eq(audits.action,"agent.contract_expired")))
        .filter(row => row.resourceId===application.id).length,1);
    });

    await t.test("only a current matching signing session authorizes PDF work and durable queue delivery", async () => {
      const { signedContractsTable: contracts, signingSessionsTable: signing, agentsTable: agencies } = await import("@workspace/db");
      const { contractQueueRolloutAllowed: allowed } = await import("../src/lib/contractQueueRollout");
      const { deliverPendingSignedContracts } = await import("../src/lib/signedContractDelivery");
      const { newestAgentArtifact } = await import("../src/lib/signedArtifactScope");
      const { and } = await import("drizzle-orm");
      const [agency] = await db.insert(agencies).values({firstName:"TEST",lastName:run}).returning();
      const [tpl] = await db.insert(templates).values({name:"TEST "+randomUUID()}).returning();
      const signerEmail = randomUUID()+"@example.invalid";
      const base = {templateId:tpl.id,agentId:agency.id,signerEmail,subjectType:"agent",subjectId:agency.id,signedAt:new Date()};
      const [session] = await db.insert(signing).values({...base,tokenHash:randomUUID(),status:"signed",
        expiresAt:new Date(Date.now()+60000)}).returning();
      const key = "/objects/signed-contracts/fixture-contract-"+session.id+".pdf";
      const [signed] = await db.insert(contracts).values({...base,signingSessionId:session.id,
        evidenceHash:"a".repeat(64),pdfObjectKey:key}).returning();
      const queueKey = "signed-contract:"+signed.id+":signer:v1";
      const mode = process.env.SIGNED_CONTRACT_DELIVERY_MODE;
      let reads=0, sent=0;
      const effects = {
        async ensurePdf(id:number) {
          assert.equal(id,signed.id);
          return {pdfObjectKey:key,evidenceHash:"a".repeat(64)};
        },
        async readPdf(path:string) {assert.equal(path,key);reads++;return Buffer.from("%PDF-1.4 test");},
        async buildEmail() {return {subject:"fixture",text:"fixture",html:"fixture"};},
        async sendEmail() {sent++;return true;},
        async notify() {return undefined as never;},
      };
      try {
        delete process.env.SIGNED_CONTRACT_DELIVERY_MODE;
        assert.equal(await allowed(queueKey,signerEmail),true);
        assert.equal(await allowed(queueKey,"wrong@example.invalid"),false);
        const publish = () => db.update(agencies).set({contractUrl:key})
          .where(and(eq(agencies.id,agency.id),newestAgentArtifact(signed.id,key))).returning({id:agencies.id});
        assert.equal((await publish()).length,1);
        for (const changed of [{signerEmail:"wrong@example.invalid"},{agentId:null},{templateId:tpl.id+1},
          {subjectId:null},{revokedAt:new Date()},{status:"expired"}]) {
          await db.update(signing).set({...base,status:"signed",revokedAt:null,...changed}).where(eq(signing.id,session.id));
          assert.equal(await allowed(queueKey,signerEmail),false);
          assert.equal((await publish()).length,0);
          await deliverPendingSignedContracts(effects);
          assert.equal(reads+sent,0);
        }
        await db.update(signing).set({status:"signed"}).where(eq(signing.id,session.id));
        await deliverPendingSignedContracts({...effects, async buildEmail(){
          await db.update(signing).set({revokedAt:new Date()}).where(eq(signing.id,session.id));
          return effects.buildEmail();
        }});
        assert.equal(sent,0);assert.equal(reads,1);
        await db.update(signing).set({revokedAt:null}).where(eq(signing.id,session.id));
        assert.equal(await deliverPendingSignedContracts(effects),true);
        assert.equal(sent,1);
        assert.equal(await allowed(queueKey,signerEmail),false);
        assert.ok((await db.select().from(contracts).where(eq(contracts.id,signed.id)))[0].emailedAt);
      } finally {
        if (mode === undefined) delete process.env.SIGNED_CONTRACT_DELIVERY_MODE;
        else process.env.SIGNED_CONTRACT_DELIVERY_MODE=mode;
      }
    });

    await t.test("session identity, lifetime, quota, read-only impersonation and revocation", async () => {
      const make = (user: typeof owner.user) => ({ user: user as any, access_token: "fixture" });
      const id = owner.user.id;
      await assert.rejects(auth.createSession(make(other.user), id));
      await Promise.all(Array.from({ length: 6 }, () => auth.createSession(make(owner.user), id)));
      const active = await db.select().from(sessionsTable).where(eq(sessionsTable.userId, id));
      assert.equal(active.length, auth.MAX_SESSIONS_PER_USER);
      cookie = await auth.createSession(make(owner.user), id);
      const parent = (await auth.getSession(cookie))!;
      assert.equal((await call("GET", "/identity")).status, 200);
      await auth.updateSession(cookie, { ...parent, access_token: "refreshed" });
      await auth.updateSession(cookie, { ...parent, adminMfaVersion: "stale" });
      assert.equal((await auth.getSession(cookie))?.access_token, "refreshed");
      const parentSid = cookie;
      cookie = await auth.createSession({ ...make(other.user), originalSid: parentSid, issued_at: parent.issued_at });
      assert.equal((await call("GET", "/identity")).status, 200);
      assert.equal((await call("POST", "/identity", {})).status, 403);
      await db.update(usersTable).set({ role: "staff" }).where(eq(usersTable.id, id));
      assert.equal((await call("GET", "/identity")).status, 401);
      cookie = parentSid;
      assert.equal((await call("GET", "/identity")).status, 401);
      const sid = eq(sessionsTable.sid, other.cookies.sid);
      const valid = (await auth.getSession(other.cookies.sid))!;
      await db.update(sessionsTable).set({ userId: id }).where(sid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ userId: other.user.id, sess: { user: other.user, issued_at: Date.now() + 60000 } }).where(sid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ sess: { ...valid }, expire: new Date(0) }).where(sid);
      await auth.touchSession(other.cookies.sid, valid.issued_at!, valid);
      assert.equal(await auth.getSession(other.cookies.sid), null);
      await db.update(sessionsTable).set({ sess: { user: { id: "invalid" } } }).where(sid);
      await auth.deleteSessionsForUser(other.user.id);
      assert.equal((await db.select().from(sessionsTable).where(sid)).length, 0);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
});
