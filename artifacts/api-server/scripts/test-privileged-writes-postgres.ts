import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import express from "express";
import { fixtureSession } from "./privileged-write-fixture";

test("transactional authority on an isolated PostgreSQL database", { timeout: 45000 }, async t => {
  const owner = await fixtureSession();
  const other = await fixtureSession();
  const { db, pool, usersTable, apiTokensTable, sessionsTable } = await import("@workspace/db");
  const [admin] = await db.insert(usersTable).values({ role: "admin", isActive: true,
    permissionOverrides: { "documents.download": false, "finance.commissions_manage": false, "settings.edit": false },
    email: `limited-${randomUUID()}@example.invalid` }).returning();
  const limited = await fixtureSession(admin);
  const app = express();
  app.use(express.json());
  let current = owner;
  app.use((req, _res, next) => {
    // Stale claims model a revocation after authentication.
    req.user = { ...current.user, emailVerified: true, effectivePermissions: ["settings.view", "settings.edit", "users.edit", "users.view", "users.delete", "documents.view", "documents.download", "finance.view",
      "finance.commissions_view", "finance.commissions_manage"] } as any;
    req.cookies = current.cookies;
    next();
  });
  for (const router of [await import("../src/routes/apiTokens"), await import("../src/routes/roles"), await import("../src/routes/finance"), await import("../src/routes/users"), await import("../src/routes/portalMgmt"),
    await import("../src/routes/auth"), await import("../src/routes/students"), await import("../src/routes/agents"), await import("../src/routes/agentOnboarding")]) {
    app.use("/api", router.default);
  }
  app.use((_e: unknown, _r: express.Request, res: express.Response, _next: express.NextFunction) =>
    res.status(500).json({ error: "fixture_failure" }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const request = async (path: string, body: unknown = {}, method = "POST") => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body) });
    return { status: res.status, cache: res.headers.get("cache-control"), data: res.status === 204 ? {} : await res.json() as any };
  };
  const create = () => request("/api-tokens", { name: "rotation-fixture", scopes: ["students:read"] });
  try {
    await t.test("verification link reissue serializes by email, never consumes other addresses or manual codes", async () => {
      const { issueEmailVerificationToken, findEmailVerificationRecipient, consumeEmailVerificationToken } =
        await import("../src/lib/emailVerificationToken");
      const { emailVerificationCodesTable: codes } = await import("@workspace/db");
      const email = `check-${randomUUID()}@example.invalid`;
      await db.insert(codes).values({email, code:"012345", expiresAt: new Date(Date.now() + 60000)});
      const links = await Promise.all(Array.from({ length: 8 }, (_, n) =>
        issueEmailVerificationToken(n % 2 ? email : " " + email.toUpperCase() + " ")));
      const rows = await db.select().from(codes).where(eq(codes.email, email));
      assert.equal(rows.filter(row => row.token && !row.used).length, 1);
      assert.equal(rows.filter(row => !row.token && !row.used).length, 1);
      assert.ok(rows.every(row => !row.token || !links.includes(row.token)));
      const recipients = await Promise.all(links.map(link => findEmailVerificationRecipient(link)));
      assert.equal(recipients.filter(value => value === email).length, 1);
      const valid = links[recipients.indexOf(email)];
      assert.equal(await db.transaction(tx => consumeEmailVerificationToken(valid, "other@example.invalid", tx)), false);
      const wins = await Promise.all(Array.from({ length: 6 }, () => db.transaction(tx =>
        consumeEmailVerificationToken(valid, email, tx))));
      assert.equal(wins.filter(Boolean).length, 1);
      assert.equal(await findEmailVerificationRecipient(valid), null);
    });
    await t.test("one concurrent rotation wins and only one active credential survives", async () => {
      const issued = await create();
      assert.equal(issued.status, 201); assert.match(issued.cache ?? "", /no-store/);
      const path = `/api-tokens/${issued.data.id}/rotate`;
      current = other;
      assert.equal((await request(path)).status, 404);
      current = owner;
      const results = await Promise.all(Array.from({ length: 6 }, () => request(path)));
      assert.deepEqual(results.map(r => r.status).sort(), [201, 404, 404, 404, 404, 404]);
      const rows = await db.select().from(apiTokensTable).where(eq(apiTokensTable.userId, owner.user.id));
      assert.equal(rows.length, 2); assert.equal(rows.filter(r => !r.revokedAt).length, 1);
      assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE user_id=$1 AND resource='api_token' AND action='rotate'", [owner.user.id])).rows[0].n, 1);
      const listed = await request("/api-tokens", undefined, "GET");
      assert.equal(listed.status, 200);
      assert.ok(listed.data.data.every((r: any) => !("token" in r) && !("tokenHash" in r)));
    });
    await t.test("expired and malformed grants cannot be renewed, revocation remains possible", async () => {
      const issued = await create();
      assert.equal(issued.status, 201);
      const id = issued.data.id;
      const path = `/api-tokens/${id}`;
      await db.update(apiTokensTable).set({ expiresAt: new Date(0) }).where(eq(apiTokensTable.id, id));
      assert.equal((await request(path + "/rotate")).status, 404);
      await db.update(apiTokensTable).set({ expiresAt: new Date(Date.now() + 30000), scopes: ["*"] }).where(eq(apiTokensTable.id, id));
      assert.equal((await request(path + "/rotate")).status, 404);
      assert.equal((await request(path + "junk/revoke")).status, 400);
      assert.equal((await request(path + "/revoke")).status, 200);
      assert.equal((await request(path + "/revoke")).status, 200);
    });
    await t.test("stale permission projection cannot mint a forbidden scope or mutate commission data", async () => {
      current = limited;
      assert.equal((await request("/api-tokens", { name: "denied", scopes: ["documents:read"] })).status, 403);
      assert.equal((await request("/commissions/2147483647", {}, "DELETE")).status, 403);
      assert.equal((await request("/roles", { name: "forbidden", displayName: "test" })).status, 403);
      current = owner;
    });
    await t.test("reserved roles, unknown grants and assigned custom roles are protected", async () => {
      const role = { name: "qa_" + randomUUID().replaceAll("-", ""), displayName: "QA" };
      assert.equal((await request("/roles", { ...role, name: "super admin" })).status, 409);
      assert.equal((await request("/roles", { ...role, permissions: ["unknown.grant"] })).status, 400);
      const created = await request("/roles", role);
      assert.equal(created.status, 201);
      const path = "/roles/" + created.data.id;
      assert.equal((await request(path, { name: "super admin" }, "PATCH")).status, 409);
      const [assigned] = await db.insert(usersTable).values({ email: `role-${randomUUID()}@example.invalid`, role: role.name, isActive: true }).returning();
      assert.equal((await request(path, { name: "other_name" }, "PATCH")).status, 409);
      assert.equal((await request(path, {}, "DELETE")).status, 409);
      await db.delete(usersTable).where(eq(usersTable.id, assigned.id));
      assert.equal((await request(path, {}, "DELETE")).status, 204);
    });
    await t.test("account reads never expose credentials and account suspension revokes sessions and API tokens", async () => {
      const [target] = await db.insert(usersTable).values({role:"staff",isActive:true,
        email:`account-${randomUUID()}@example.invalid`, passwordHash:randomUUID(), replitId:randomUUID(),
        passwordResetToken:randomUUID(), passwordResetExpires:new Date(Date.now()+60_000), emailVerificationToken:randomUUID()}).returning();
      const targetSession = await fixtureSession(target);
      const path = "/users/" + target.id;
      await db.insert(apiTokensTable).values({
        userId:target.id,createdBy:target.id,name:"fixture",tokenHash:randomUUID().replaceAll("-","").repeat(2),
        tokenPrefix:"fixture",scopes:["students:read"],
      });
      const get = await request(path, {}, "GET");
      assert.equal(get.status, 200); assert.match(get.cache ?? "", /no-store/);
      const edited = await request(path,{firstName:"Scoped"},"PATCH");
      assert.equal(edited.status, 200);
      for (const result of [get.data, edited.data]) {
        assert.equal(result.id, target.id);
        for (const key of ["passwordHash","passwordResetToken","passwordResetExpires","emailVerificationToken","replitId"])
          assert.equal(key in result, false, key);
      }
      assert.equal((await request(path,{permissionOverrides:{"documents.view":"false"}},"PATCH")).status,400);
      assert.equal((await request(path,{permissionOverrides:{"arbitrary.action":true}},"PATCH")).status,400);
      assert.equal((await request("/users/"+owner.user.id,{isActive:false},"PATCH")).status,403);
      assert.equal((await request(path+"/purge")).status,403);
      assert.equal((await request(path,{isActive:false},"PATCH")).status,200);
      const [token] = await db.select({revokedAt:apiTokensTable.revokedAt}).from(apiTokensTable).where(eq(apiTokensTable.userId,target.id));
      assert.ok(token.revokedAt);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,targetSession.cookies.sid))).length,0);
      assert.equal((await request(path,{isActive:true},"PATCH")).status,200);
      const [again] = await db.select().from(apiTokensTable).where(eq(apiTokensTable.userId,target.id));
      assert.ok(again.revokedAt);
    });

    await t.test("identity, access and password changes retire the old sessions and credentials", async () => {
      const [target] = await db.insert(usersTable).values({ role: "student", isActive: true, emailVerified: true,
        email: `address-${randomUUID()}@example.invalid`, passwordResetToken: randomUUID(),
        passwordResetExpires: new Date(Date.now()+60000), emailVerificationToken: randomUUID() }).returning();
      const path = "/users/" + target.id;
      const issue = async () => {
        const session = await fixtureSession(target);
        const [token] = await db.insert(apiTokensTable).values({ userId:target.id, createdBy:target.id,
          name:"fixture", tokenHash:randomUUID().replaceAll("-","").repeat(2), tokenPrefix:"fixture", scopes:["students:read"] }).returning();
        return async (active = false) => {
          assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,session.cookies.sid))).length, active ? 1 : 0);
          const [after] = await db.select().from(apiTokensTable).where(eq(apiTokensTable.id,token.id));
          assert.equal(after.revokedAt === null, active);
        };
      };
      const check = await issue();
      assert.equal((await request(path + "bad", { firstName:"invalid" }, "PATCH")).status, 400);
      assert.equal((await request(path, { email: " " }, "PATCH")).status, 400);
      assert.equal((await request(path, { email: target.email }, "PATCH")).status, 200);
      await check(true);
      const address = `new-${randomUUID()}@example.invalid`;
      assert.equal((await request(path,{email:address.toUpperCase()},"PATCH")).status,200);
      await check();
      const [updated] = await db.select().from(usersTable).where(eq(usersTable.id,target.id));
      assert.equal(updated.email,address); assert.equal(updated.emailVerified,false);
      assert.equal(updated.passwordResetToken,null); assert.equal(updated.emailVerificationToken,null);
      const afterGrant = await issue();
      assert.equal((await request(path,{permissionOverrides:{"documents.view":false}},"PATCH")).status,200);
      await afterGrant();
      const afterPassword = await issue();
      assert.equal((await request(path+"/set-password",{ password:"TEST-Strong-Password-123!" })).status,200);
      await afterPassword();
    });
    await t.test("ledger deletion validates the whole set and preserves transaction and payout history", async () => {
      const { commissionsTable, financialTransactionsTable, staffCommissionPayoutsTable, serviceFeesTable } = await import("@workspace/db");
      const name = "QA-" + randomUUID();
      const [clean, paid, payout] = await db.insert(commissionsTable).values([
        { universityName:name }, { universityName:name }, { universityName:name },
      ]).returning();
      await db.insert(financialTransactionsTable).values({type:"collection", commissionId:paid.id,amount:"1.00",currency:"USD"});
      await db.insert(staffCommissionPayoutsTable).values({staffUserId:admin.id, commissionId:payout.id,amount:"1.00",currency:"USD"});
      const bulk = "/commissions/bulk-delete";
      for (const invalid of ["1bad", true, 1.25, {}, [paid.id], 2147483648]) {
        assert.equal((await request(bulk, { ids:[clean.id,invalid] })).status,400);
      }
      assert.equal((await request(bulk, {ids:[clean.id,2147483647]})).status,404);
      assert.equal((await request(bulk+"-by-university",{universityNames:[name, null]})).status,400);
      assert.equal((await request(bulk+"-by-university",{universityNames:[name]})).status,409);
      for (const target of [paid,payout]) {
        assert.equal((await request("/commissions/"+target.id,{},"DELETE")).status,409);
        assert.equal((await request(bulk,{ids:[clean.id,target.id]})).status,409);
        assert.equal((await request("/commissions/"+target.id,{staffUserId:admin.id},"PATCH")).status,409);
      }
      assert.equal((await db.select().from(commissionsTable).where(eq(commissionsTable.universityName,name))).length,3);
      const deleted = await request(bulk,{ids:[clean.id,String(clean.id)]});
      assert.equal(deleted.status,200); assert.equal(deleted.data.deleted,1);
      const [fee, protectedFee] = await db.insert(serviceFeesTable).values([
        { totalAmount:"2.00" }, {totalAmount:"2.00",firstInstallmentPaidAt:new Date()},
      ]).returning();
      const fees = "/service-fees/bulk-delete";
      assert.equal((await request(fees,{ids:[fee.id,String(fee.id)+"bad"]})).status,400);
      assert.equal((await request(fees,{ids:[fee.id,2147483647]})).status,404);
      assert.equal((await request(fees,{ids:[fee.id,protectedFee.id]})).status,409);
      assert.equal((await request("/service-fees/"+protectedFee.id,{},"DELETE")).status,409);
      assert.equal((await request(fees,{ids:[fee.id]})).data.deleted,1);
    });
    await t.test("posted fees, commission and invoice keep a live student/application binding", async () => {
      const { applicationsTable, studentsTable, invoicesTable } = await import("@workspace/db");
      const [student, unrelated] = await db.insert(studentsTable).values([
        {firstName:"TEST",lastName:randomUUID()}, {firstName:"TEST",lastName:randomUUID()},
      ]).returning();
      const [app] = await db.insert(applicationsTable).values({studentId:student.id}).returning();
      const payload = {applicationId:app.id,studentId:unrelated.id,programFee:100,universityCommissionRate:10};
      assert.equal((await request("/commissions",payload)).status,409);
      const created = await request("/commissions",{...payload,studentId:student.id});
      assert.equal(created.status,201);
      assert.equal((await request("/commissions/"+created.data.id,{studentId:unrelated.id},"PATCH")).status,409);
      const invoice = await request("/invoices",{studentId:student.id,amount:10,status:"paid",currency:"USD"});
      assert.equal(invoice.status,201);
      assert.equal((await request("/invoices/"+invoice.data.id,{amount:1},"PATCH")).status,409);
      const [saved] = await db.select().from(invoicesTable).where(eq(invoicesTable.id,invoice.data.id));
      assert.equal(Number(saved.amount),10);
      assert.equal((await request("/invoices",{studentId:true,amount:1})).status,400);
    });

    await t.test("stale administrative grants cannot change users or open a child session", async () => {
      const [target] = await db.insert(usersTable).values({role:"staff",isActive:true,email:`deny-${randomUUID()}@example.invalid`}).returning();
      const path = "/users/" + target.id;
      const [sid] = await db.select().from(sessionsTable).where(eq(sessionsTable.sid,owner.cookies.sid));
      await db.update(sessionsTable).set({expire:new Date(0)}).where(eq(sessionsTable.sid,owner.cookies.sid));
      try {
        assert.equal((await request(path,{firstName:"rejected"},"PATCH")).status,403);
        assert.equal((await request(path,{},"DELETE")).status,403);
        assert.equal((await request(path+"/impersonate")).status,403);
        const [untouched] = await db.select().from(usersTable).where(eq(usersTable.id,target.id));
        assert.equal(untouched.firstName,target.firstName);
        assert.equal(untouched.deletedAt,null);
      } finally {
        await db.update(sessionsTable).set({expire:sid.expire}).where(eq(sessionsTable.sid,owner.cookies.sid));
      }
    });

    await t.test("portal rotation, lookup and revocation leave the same key in other organizations intact", async () => {
      process.env.ENCRYPTION_KEY ||= randomUUID();
      const { portalCredentialsTable: creds, portalUniversitiesTable: partners } = await import("@workspace/db");
      const { getPortalCredentials, setPortalCredentials } = await import("../src/lib/portalCredentials");
      const { checkHasPortalCredentials, batchPortalCredentialKeys, resolvePortalCreds } = await import("../src/lib/portalCreds");
      const worker = await import("../../portal-automation-worker/src/credResolver");
      const key = "qa" + randomUUID().replaceAll("-", "");
      const path = "/portal-universities/" + key + "/credentials";
      const credentials = () => ({ username: randomUUID(), password: randomUUID() });
      const foreign = credentials();
      await db.transaction(tx => setPortalCredentials(111, key, foreign, tx));
      assert.equal((await request(path, {}, "DELETE")).status, 404);
      await db.insert(partners).values({ universityKey:key, universityName:key, adapterKey:key, isActive:false });
      assert.equal(await checkHasPortalCredentials(key), false);
      assert.equal((await batchPortalCredentialKeys())(key), false);
      await assert.rejects(resolvePortalCreds(key));
      await assert.rejects(worker.resolvePortalCreds(key));
      current = limited;
      try {
        assert.equal((await request(path, credentials(), "PUT")).status, 403);
      } finally {
        current = owner;
      }
      assert.equal(await getPortalCredentials(null, key), null);
      const changes = [credentials(), credentials()];
      const responses = await Promise.all(changes.map(value => request(path, value, "PUT")));
      for (const result of responses) {
        assert.equal(result.status, 200);
        assert.equal(changes.some(value => JSON.stringify(result.data).includes(value.password)), false);
      }
      const rows = await db.select().from(creds).where(eq(creds.portalKey,key));
      assert.equal(rows.filter(row => row.organizationId === null && !row.deletedAt).length, 1);
      const api = await resolvePortalCreds(key);
      assert.ok(changes.some(value => api.password === value.password));
      assert.ok((await worker.resolvePortalCreds(key)).password === api.password);
      assert.equal((await batchPortalCredentialKeys())(key), true);
      assert.equal((await request(path, {}, "DELETE")).status, 200);
      const env = key.toUpperCase();
      process.env[env + "_USER"] = randomUUID();
      process.env[env + "_PASSWORD"] = randomUUID();
      try {
        assert.equal(await checkHasPortalCredentials(key), false);
        assert.equal((await batchPortalCredentialKeys())(key), false);
        await assert.rejects(resolvePortalCreds(key));
        await assert.rejects(worker.resolvePortalCreds(key));
      } finally {
        delete process.env[env + "_USER"];
        delete process.env[env + "_PASSWORD"];
      }
      assert.ok((await getPortalCredentials(111,key))?.password === foreign.password);
      assert.equal(await getPortalCredentials(112,key), null);
      assert.equal((await request(path, credentials(), "PUT")).status, 200);
      const [live] = rows.filter(row => row.organizationId === null);
      await db.insert(creds).values({portalKey:key, usernameEnc:live.usernameEnc, passwordEnc:live.passwordEnc});
      await assert.rejects(resolvePortalCreds(key));
      await assert.rejects(worker.resolvePortalCreds(key));
      assert.equal((await request(path, credentials(), "PUT")).status, 409);
    });

    await t.test("shared portal queue, repair and status polling skip organization-bound submissions", async () => {
      const { portalUniversitiesTable: partners, portalSubmissionsTable: jobs, studentsTable, applicationsTable } = await import("@workspace/db");
      const { claimById, claimNext, cancelStaleIneligibleQueued, claimDuePortalStatusChecks } = await import("@workspace/portal-runner");
      const key = "qa" + randomUUID().replaceAll("-", "");
      const [student] = await db.insert(studentsTable).values({ firstName:"TEST", lastName:key }).returning();
      const [application] = await db.insert(applicationsTable).values({ studentId:student.id }).returning();
      const scope = { applicationId:application.id, universityKey:key, universityName:key, adapterKey:key };
      await db.insert(partners).values({ universityKey:key, universityName:key, adapterKey:key, isActive:false });
      const [foreign] = await db.insert(jobs).values({ ...scope, organizationId:111, createdAt:new Date(0) }).returning();
      assert.equal(await claimById(foreign.id,key), null);
      assert.equal(await claimNext(key,[key]), null);
      assert.deepEqual(await cancelStaleIneligibleQueued([key],["submitted"],60000), []);
      const [shared] = await db.insert(jobs).values(scope).returning();
      const rotated = await request("/portal-universities/" + key + "/credentials",
        {username:randomUUID(), password:randomUUID()}, "PUT");
      assert.equal(rotated.status, 200);
      const state = async (id:number) => (await db.select().from(jobs).where(eq(jobs.id,id)))[0];
      assert.equal((await state(foreign.id)).status, "queued");
      assert.equal((await state(shared.id)).status, "canceled");
      await db.update(jobs).set({status:"submitted", externalRef:key, statusCheckNextAt:new Date(0)})
        .where(eq(jobs.universityKey,key));
      const due = await claimDuePortalStatusChecks({workerId:key});
      assert.ok(due.some(row => row.id === shared.id));
      assert.ok(!due.some(row => row.id === foreign.id));
    });

    await t.test("password recovery consumes one link and revokes only the subject's old credentials", async () => {
      const { createHash } = await import("node:crypto");
      const { adminMfaChallengesTable: challenges } = await import("@workspace/db");
      const token = randomUUID();
      const email = randomUUID() + "@example.invalid";
      const [account] = await db.insert(usersTable).values({ email, role:"student", isActive:true, emailVerified:true,
        passwordResetToken:createHash("sha256").update(token).digest("hex"), passwordResetExpires:new Date(Date.now()+120000) }).returning();
      const session = await fixtureSession(account);
      const [api] = await db.insert(apiTokensTable).values({userId:account.id,createdBy:account.id,name:"recovery",
        tokenHash:randomUUID().replaceAll("-","").repeat(2),tokenPrefix:"fixture",scopes:["students:read"]}).returning();
      await db.insert(challenges).values({userId:account.id, tokenHash:randomUUID().replaceAll("-","").repeat(2),
        passwordFingerprint:randomUUID().replaceAll("-","").repeat(2),credentialVersion:randomUUID(),
        expiresAt:new Date(Date.now()+120000)});
      const password = "Test-0-" + randomUUID();
      const reset = () => request("/auth/set-password", {token,password});
      const attempts = await Promise.all([reset(),reset()]);
      assert.deepEqual(attempts.map(r=>r.status).sort(), [200,400]);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,session.cookies.sid))).length,0);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,owner.cookies.sid))).length,1);
      assert.equal((await db.select().from(challenges).where(eq(challenges.userId,account.id))).length,0);
      assert.ok((await db.select().from(apiTokensTable).where(eq(apiTokensTable.id,api.id)))[0].revokedAt);
      const login = await request("/auth/login", {email,password});
      assert.equal(login.status,200);
      assert.equal(login.data.user.id,account.id);
    });

    await t.test("email verification does not mint staff login sessions", async () => {
      const { emailVerificationCodesTable: codes } = await import("@workspace/db");
      const email = randomUUID()+"@example.invalid";
      const [account] = await db.insert(usersTable).values({email, role:"staff",isActive:true,emailVerified:false,passwordHash:"fixture"}).returning();
      await db.insert(codes).values({email,code:"123456",expiresAt:new Date(Date.now()+120000)});
      const result = await request("/auth/verify-email",{email,code:"123456"});
      assert.equal(result.status,200);
      assert.deepEqual(result.data,{verified:true});
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.userId,account.id))).length,0);
    });

    await t.test("student password changes require the actual account link and refuse ambiguous ownership", async () => {
      const { studentsTable: students } = await import("@workspace/db");
      const email = randomUUID()+"@example.invalid";
      const [user] = await db.insert(usersTable).values({email,role:"student",isActive:true,passwordHash:"fixture"}).returning();
      const [unlinked, linked] = await db.insert(students).values([
        {firstName:"TEST",lastName:randomUUID(),email},
        {firstName:"TEST",lastName:randomUUID(),userId:user.id},
      ]).returning();
      const set = (id:number|string) => request("/students/"+id+"/set-password",{password:"Test-0-"+randomUUID()});
      assert.equal((await set(unlinked.id)).status,409);
      assert.equal((await set(linked.id+"abc")).status,400);
      assert.equal((await db.select().from(usersTable).where(eq(usersTable.id,user.id)))[0].passwordHash,"fixture");
      const session = await fixtureSession(user);
      assert.equal((await set(linked.id)).status,200);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,session.cookies.sid))).length,0);
      await db.update(students).set({userId:user.id}).where(eq(students.id,unlinked.id));
      assert.equal((await set(linked.id)).status,403);
    });

    await t.test("agent onboarding only consumes its own one-time grant on the intended active account", async()=>{
      const {createHash,randomBytes} = await import("node:crypto");
      const {emailVerificationCodesTable:codes} = await import("@workspace/db");
      const email = randomUUID()+"@example.invalid";
      const [account] = await db.insert(usersTable).values({email,role:"agent",isActive:true,emailVerified:false}).returning();
      const hash = (value:string) => createHash("sha256").update(value).digest("hex");
      const token = account.id+"."+randomBytes(24).toString("base64url");
      const prefix = "agency:"+account.id+":";
      const expiresAt = new Date(Date.now()+120000);
      await db.insert(codes).values([{email,code:"123456",expiresAt},{email,code:hash(prefix+"234567"),token:prefix+hash(token),expiresAt}]);
      const verify = async (body:object) => fetch(base+"/agents/onboarding/verify-with-link",{
        method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:5173"},body:JSON.stringify(body),
      });
      assert.equal((await verify({email,code:"123456"})).status,400);
      await db.update(usersTable).set({isActive:false}).where(eq(usersTable.id,account.id));
      assert.equal((await verify({token})).status,400);
      await db.update(usersTable).set({isActive:true}).where(eq(usersTable.id,account.id));
      const results = await Promise.all([verify({token}),verify({email,code:"234567"})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
      assert.equal(results.filter(r=>r.headers.has("set-cookie")).length,1);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.userId,account.id))).length,1);
    });

    await t.test("agency creation is atomic and does not generate a reusable password",async()=>{
      const {agentsTable:agencies,branchesTable:branches} = await import("@workspace/db");
      const email = randomUUID()+"@example.invalid";
      const body={email,firstName:"TEST",lastName:"Agency"};
      const [archived] = await db.insert(branches).values({name:randomUUID(),archivedAt:new Date()}).returning();
      assert.equal((await request("/agents",{...body,branchIds:[archived.id]})).status,403);
      assert.equal((await db.select().from(usersTable).where(eq(usersTable.email,email))).length,0);
      assert.equal((await db.select().from(agencies).where(eq(agencies.email,email))).length,0);
      assert.equal((await request("/agents",{...body,branchIds:["bad"]})).status,400);
      assert.equal((await request("/agents",body)).status,422);
      assert.equal((await request("/agents",{...body,branchIds:[]})).status,422);
      const [open]=await db.insert(branches).values({name:randomUUID()}).returning();
      const created=await request("/agents",{...body,branchIds:[open.id]});
      assert.equal(created.status,201);
      const [user]=await db.select().from(usersTable).where(eq(usersTable.email,email));
      assert.equal(user.passwordHash,null);assert.ok(user.passwordResetToken);
      assert.equal(user.id,created.data.userId);
      assert.equal((await request("/agents",{...body,branchIds:[open.id]})).status,409);
    });

    await t.test("only the current agency owner can submit pending contract intake",async()=>{
      const {agentsTable:agencies,signingSessionsTable:signing,contractTemplatesTable:templates} = await import("@workspace/db");
      const email=randomUUID()+"@example.invalid";
      const [account]=await db.insert(usersTable).values({email,role:"agent",emailVerified:true,isActive:true}).returning();
      const [agency]=await db.insert(agencies).values({firstName:"TEST",lastName:randomUUID(),email,userId:account.id}).returning();
      const [tpl]=await db.insert(templates).values({name:randomUUID()}).returning();
      const [session]=await db.insert(signing).values({tokenHash:randomUUID(),templateId:tpl.id,agentId:agency.id,
        signerEmail:email,status:"intake_pending",isPrimaryOnboarding:true,expiresAt:new Date(Date.now()+60000)}).returning();
      const [staff]=await db.insert(usersTable).values({email:randomUUID()+"@example.invalid",role:"agent_staff",
        emailVerified:true,isActive:true,managingAgentId:agency.id}).returning();
      const intake=()=>request("/contracts/me/intake",{intake:{company:"TEST"}});
      try {
        current=await fixtureSession(staff);
        assert.equal((await intake()).status,403);
        assert.equal((await request("/contracts/me/pdf",{},"GET")).status,403);
        current=await fixtureSession(account);
        assert.equal((await intake()).status,200);
        await db.update(signing).set({revokedAt:new Date()}).where(eq(signing.id,session.id));
        assert.equal((await intake()).status,403);
        await db.update(usersTable).set({emailVerified:false}).where(eq(usersTable.id,account.id));
        await db.update(signing).set({revokedAt:null}).where(eq(signing.id,session.id));
        assert.equal((await intake()).status,403);
      } finally {current=owner;}
    });

    await t.test("agency grants are current and staff changes revoke sessions without exposing recovery fields", async () => {
      const { agentsTable: agencies } = await import("@workspace/db");
      const [parent,child] = await db.insert(usersTable).values(["agent","sub_agent"].map(role =>
        ({role,email:randomUUID()+"@example.invalid",isActive:true,emailVerified:true}))).returning();
      const [agency] = await db.insert(agencies).values({userId:parent.id,firstName:"TEST",lastName:randomUUID()}).returning();
      const [sub] = await db.insert(agencies).values({userId:child.id,parentAgentId:agency.id,firstName:"TEST",lastName:randomUUID()}).returning();
      const password = "Test-0-"+randomUUID();
      const childSession = await fixtureSession(child);
      const actor = await fixtureSession(parent);
      current = actor;
      try {
        const root = "/agents/me/staff";
        const created = await request(root,{firstName:"TEST",lastName:"QA",email:randomUUID()+"@example.invalid",password});
        assert.equal(created.status,201);
        const path = root+"/"+created.data.id;
        const staff = await fixtureSession({id:created.data.id,role:"agent_staff"});
        await db.update(usersTable).set({passwordResetToken:randomUUID()}).where(eq(usersTable.id,created.data.id));
        const read = await request(path,{},"PATCH");
        assert.equal(read.status,200);
        assert.ok(!("passwordResetToken" in read.data));
        assert.equal((await request(path,{permissions:["unknown"]},"PATCH")).status,400);
        assert.equal((await request(path,{permissions:["documents"]},"PATCH")).status,200);
        assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,staff.cookies.sid))).length,0);
        const childPath = "/agents/me/sub-agents/"+sub.id+"/set-password";
        assert.equal((await request(childPath,{password})).status,200);
        assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,childSession.cookies.sid))).length,0);
        await db.update(usersTable).set({permissionOverrides:{"agents.manage_sub_agents":false}}).where(eq(usersTable.id,parent.id));
        assert.equal((await request(childPath,{password})).status,403);
        await db.update(agencies).set({canManageStaff:false}).where(eq(agencies.id,agency.id));
        assert.equal((await request(path,{password},"PATCH")).status,404);
        assert.equal((await request(path,{},"DELETE")).status,404);
        assert.equal((await db.select().from(usersTable).where(eq(usersTable.id,created.data.id)))[0].deletedAt,null);
      } finally {current = owner;}
      const before = (await db.select().from(usersTable).where(eq(usersTable.id,parent.id)))[0];
      const response = await request("/agents/"+agency.id+"/resend-credentials");
      assert.equal(response.status,200);
      assert.equal(response.data.emailSent,false);
      const after = (await db.select().from(usersTable).where(eq(usersTable.id,parent.id)))[0];
      assert.ok(after.passwordHash === before.passwordHash && !!after.passwordResetToken);
      assert.equal((await request("/agents/"+agency.id+"/set-password",{password})).status,200);
      assert.equal((await db.select().from(sessionsTable).where(eq(sessionsTable.sid,actor.cookies.sid))).length,0);
      await db.update(agencies).set({userId:other.user.id}).where(eq(agencies.id,agency.id));
      assert.equal((await request("/agents/"+agency.id+"/set-password",{password})).status,403);
      assert.equal((await request("/agents/"+agency.id+"/resend-credentials")).status,403);
    });

    await t.test("expired, impersonated, reassigned or revoked sessions lose access before write", async () => {
      const sid = eq(sessionsTable.sid, owner.cookies.sid);
      await db.update(sessionsTable).set({ expire: new Date(0) }).where(sid);
      assert.equal((await create()).status, 403);
      await db.update(sessionsTable).set({ expire: new Date(Date.now() + 60000),
        sess: { user: owner.user, issued_at: Date.now(), originalSid: other.cookies.sid } }).where(sid);
      assert.equal((await create()).status, 403);
      await db.update(sessionsTable).set({ userId: other.user.id, sess: { user: owner.user, issued_at: Date.now() } }).where(sid);
      assert.equal((await create()).status, 403);
      await db.delete(sessionsTable).where(sid);
      assert.equal((await create()).status, 403);
      assert.equal((await request("/roles", { name: "gone", displayName: "test" })).status, 403);
      current = other;
      await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, other.user.id));
      assert.equal((await create()).status, 403);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
});
