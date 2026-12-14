import { fixtureSession } from "./privileged-write-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

test("document boundaries, delete races and atomic audit on real PostgreSQL", async (t) => {
  const { db, pool, usersTable, studentsTable, documentsTable, branchesTable } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_database() name,current_user role")).rows[0], { name: "fasos_apply_local", role: "fas_migrator" });
  const { default: express } = await import("express");
  const { default: router } = await import("../src/routes/documents");
  const { feedBus } = await import("../src/lib/feedBus");
  const run = randomUUID();
  const [branchA, branchB] = await db.insert(branchesTable).values([{ name: `TEST A ${run}` }, { name: `TEST B ${run}` }]).returning();
  const [staff, admin, branchAdmin] = await db.insert(usersTable).values([
    { email: `TEST-staff-${run}@findandstudy.com`, role: "staff", isActive: true, branchId: branchA.id, permissionOverrides: { "records.view_others": false, "documents.delete": true } },
    { email: `TEST-admin-${run}@findandstudy.com`, role: "super_admin", isActive: true },
    { email: `TEST-branch-${run}@example.invalid`, role: "admin", isActive: true, branchId: branchA.id, permissionOverrides: { "finance.view": true, "finance.commissions_view": false } },
  ]).returning();
  const [own, otherBranch, unassignedOtherBranch] = await db.insert(studentsTable).values([
    { firstName: "TEST", lastName: run, branchId: branchA.id, assignedToId: staff.id },
    { firstName: "TEST", lastName: run, branchId: branchB.id, assignedToId: staff.id },
    { firstName: "TEST", lastName: run, branchId: branchB.id },
  ]).returning();
  async function doc(studentId = own.id) {
    return (await db.insert(documentsTable).values({ studentId, name: "TEST DOCUMENT", type: "other", status: "pending" }).returning())[0];
  }
  const app = express(); app.use(express.json());
  const sessions = await Promise.all([staff, admin, branchAdmin].map(user => fixtureSession(user)));
  app.use((req, _res, next) => {
    const index = req.header("x-test-admin") ? 1 : req.header("x-branch-admin") ? 2 : 0;
    const permissions = ["documents.view", "documents.download", "documents.upload", "documents.verify", "documents.delete"];
    if (req.header("x-test-no-view")) permissions.splice(permissions.indexOf("documents.view"), 1);
    if (req.header("x-test-no-download")) permissions.splice(permissions.indexOf("documents.download"), 1);
    if (req.header("x-test-view-others")) permissions.push("records.view_others");
    req.user = { ...[staff, admin, branchAdmin][index], effectivePermissions: permissions } as any;
    req.cookies = sessions[index].cookies;
    next();
  });
  app.use("/api", router);
  app.use("/api", (await import("../src/routes/applicationStageDocuments")).default);
  app.get("/api/test-unrelated", (_req, res) => res.json({ ok: true }));
  app.use((_err: unknown, _req: any, res: any, _next: any) => res.status(500).json({ error: "TEST INJECTED FAILURE" }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  async function call(method: string, path: string, body?: unknown, asAdmin = false, viewOthers = false) {
    const r = await fetch(origin + path, { method, headers: { "content-type": "application/json", ...(asAdmin ? { "x-test-admin": "1" } : {}), ...(viewOthers ? { "x-test-view-others": "1" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const raw = await r.text(); return { status: r.status, body: raw ? JSON.parse(raw) : null, cache: r.headers.get("cache-control") };
  }
  async function row(id: number) { return (await pool.query("SELECT student_id,deleted_at FROM documents WHERE id=$1", [id])).rows[0]; }
  try {
    const { applicationsTable, applicationStageDocumentsTable } = await import("@workspace/db");
    async function stageFile(studentId = own.id, branchId = branchA.id, assignedToId = staff.id) {
      const [application] = await db.insert(applicationsTable).values({ studentId, branchId, assignedToId }).returning();
      const [file] = await db.insert(applicationStageDocumentsTable).values({
        applicationId: application.id, stage: "inquiry", fileName: "TEST stage.pdf",
        fileUrl: "https://example.invalid/stage-private", fileData: "cHJpdmF0ZQ==", uploadedByRole: "staff",
        uploadedBy: staff.id, isMissingDocNote: false, mimeType: "application/pdf",
      }).returning();
      const list = origin + "/api/applications/" + application.id + "/stage-documents";
      return { application, file, list, url: list + "/" + file.id };
    }
    await t.test("stage document lists and download enforce separate grants and never cache responses", async () => {
      const owned = await stageFile();
      const others = [await stageFile(own.id, branchB.id), await stageFile(own.id, branchA.id, admin.id)];
      const headers = { "x-test-no-download": "1" };
      for (const url of [owned.list, origin + "/api/students/" + own.id + "/application-documents"]) {
        const response = await fetch(url, { headers });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("cache-control") ?? "", /no-store/);
        const rows = await response.json() as any[];
        assert.equal(rows.length, 1);
        assert.equal(rows[0].id, owned.file.id);
        assert.equal(rows[0].fileUrl, null);
        assert.equal("fileData" in rows[0], false);
      }
      for (const entry of others) {
        assert.equal((await fetch(entry.list)).status, 403);
        assert.equal((await fetch(entry.url + "/download")).status, 403);
      }
      assert.equal((await fetch(owned.list, { headers: { "x-test-no-view": "1" } })).status, 403);
      assert.equal((await fetch(owned.url + "/download", { headers })).status, 403);
      const download = await fetch(owned.url + "/download");
      assert.equal(download.status, 200); assert.equal(await download.text(), "private");
      assert.match(download.headers.get("cache-control") ?? "", /no-store/);
      assert.equal(download.headers.get("referrer-policy"), "no-referrer");
      const receipt = await pool.query("SELECT changes FROM audit_logs WHERE action='authorize_stage_document_access' AND resource_id=$1", [owned.application.id]);
      assert.deepEqual(JSON.parse(receipt.rows[0].changes), { branchId: branchA.id, applicationBranchId: branchA.id, docId: owned.file.id });
      const link = await stageFile();
      await pool.query("UPDATE application_stage_documents SET file_data=NULL, file_url=$1 WHERE id=$2", ["//example.invalid/private",link.file.id]);
      const denied = await fetch(link.url+"/download", {redirect:"manual"});
      assert.equal(denied.status,404);
      assert.equal(denied.headers.has("location"),false);
    });
    await t.test("stage uploads, metadata edits, note changes and deletes respect both branch boundaries", async () => {
      const headers = { "x-branch-admin": "1", "content-type": "application/json" };
      for (const entry of [await stageFile(otherBranch.id, branchB.id), await stageFile(own.id, branchB.id)]) {
        const note = entry.list.replace("stage-documents", "missing-doc-notes");
        for (const [method, url] of [["GET", entry.list], ["GET", entry.url + "/download"],
          ["POST", entry.list], ["PATCH", entry.url], ["DELETE", entry.url],
          ["GET", note], ["POST", note], ["PATCH", note + "/1"], ["DELETE", note + "/1"]]) {
          const response = await fetch(url, { headers, method, body: method === "GET" ? undefined : "{}" });
          assert.equal(response.status, 403, method + " " + url);
        }
        const central = await fetch(entry.url + "/download", { headers: { "x-test-admin": "1" } });
        assert.equal(central.status, entry.application.studentId === otherBranch.id ? 200 : 403);
      }
      const ownEntry = await stageFile();
      const edit = await fetch(ownEntry.url, { method: "PATCH", headers: { ...headers, "x-test-no-download": "1" },
        body: JSON.stringify({ validUntil: "2028-01-01" }) });
      assert.equal(edit.status, 200);
      const metadata = await edit.json() as any;
      assert.ok(metadata.validUntil); assert.ok(!("fileUrl" in metadata) && !("fileData" in metadata));
      const deletion = await fetch(ownEntry.url, { method: "DELETE", headers: { "x-test-admin": "1" } });
      assert.equal(deletion.status, 204);
      const receipts = await pool.query("SELECT changes FROM audit_logs WHERE resource='application' AND resource_id=$1 AND action IN ('update_stage_document','delete_stage_document')", [ownEntry.application.id]);
      assert.equal(receipts.rows.length,2);
      for (const row of receipts.rows) {
        const changes=JSON.parse(row.changes);
        assert.equal(changes.branchId,branchA.id);
        assert.equal(changes.applicationBranchId,branchA.id);
      }
    });
    await t.test("stage file registration validates one source, real byte length and live approval authority", async () => {
      const { eq } = await import("drizzle-orm");
      const { pipelineStagesTable } = await import("@workspace/db");
      const entry = await stageFile();
      const stage = "upload-" + run.slice(0,8);
      await db.insert(pipelineStagesTable).values({key:stage,label:"Test",entityType:"application",uploadPermissionLevel:"staff_only"});
      const fileData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
      const payload = {stage, fileName:"proof.png", mimeType:"image/png", sizeBytes:1, fileData};
      const send = (body:object) => fetch(entry.list, {method:"POST",headers:{"x-branch-admin":"1","content-type":"application/json"}, body:JSON.stringify(body)});
      for (const invalid of [{fileData:fileData+"!"}, {fileUrl:"https://example.invalid/other"}, {fileData:[1,2]},
        {fileData:null,fileUrl:"https://fixture@example.invalid/path"}]) {
        assert.equal((await send({...payload,...invalid})).status,400);
      }
      const [ticket] = await db.insert(applicationStageDocumentsTable).values({
        applicationId:entry.application.id, stage, fileName:"requested document", uploadedByRole:"admin", uploadedBy:branchAdmin.id,
        isMissingDocNote:true, isCustom:true,
      }).returning();
      assert.equal((await send({...payload,respondingToNoteId:ticket.id,documentNameOverride:"different document"})).status,403);
      const mirrors = async () => (await db.select().from(documentsTable).where(eq(documentsTable.applicationId,entry.application.id)));
      assert.equal((await mirrors()).length,0);
      const before = branchAdmin.permissionOverrides as Record<string,boolean> | null;
      await db.update(usersTable).set({permissionOverrides:{...before,"documents.verify":false}}).where(eq(usersTable.id,branchAdmin.id));
      try {
        const result = await send(payload);
        assert.equal(result.status,201,await result.clone().text());
        const created = await result.json();
        assert.equal(created.sizeBytes,Buffer.from(fileData,"base64").length);
        assert.ok(!("fileData" in created) && !("fileUrl" in created));
        const m = await mirrors();
        assert.equal(m.length,1); assert.equal(m[0].sourceStageDocumentId,created.id);
        assert.equal(m[0].status,"pending"); assert.equal(m[0].sizeBytes,created.sizeBytes);
        const receipts = await pool.query("SELECT changes FROM audit_logs WHERE action='upload_stage_document' AND resource_id=$1",[entry.application.id]);
        assert.equal(receipts.rows.length,1);assert.equal(JSON.parse(receipts.rows[0].changes).mirrorStatus,"pending");
      } finally {
        await db.update(usersTable).set({permissionOverrides:before}).where(eq(usersTable.id,branchAdmin.id));
      }
      assert.equal((await send(payload)).status,201);
      assert.deepEqual((await mirrors()).map(d=>d.status).sort(),["approved","pending"]);
    });
    await t.test("only an authorized approval completes the exact request and advances once, atomically", async () => {
      const { eq } = await import("drizzle-orm");
      const { pipelineStagesTable } = await import("@workspace/db");
      const { reEvaluateMandatoryDocs } = await import("../src/lib/mandatoryDocs");
      const entry = await stageFile();
      const { waitingForDocumentApproval } = await import("../src/lib/missingDocsFulfillment");
      const appId = entry.application.id;
      const stage = "review-" + run.slice(0,8);
      const [target] = await db.insert(pipelineStagesTable).values({
        key:stage+"-next",label:"Next",entityType:"application",
      }).returning();
      await db.insert(pipelineStagesTable).values({ key:stage,label:"Review",entityType:"application",
        uploadPermissionLevel:"staff_only",missingDocsFulfilledTargetStageId:target.id });
      await db.update(applicationsTable).set({stage:"missing_docs"}).where(eq(applicationsTable.id,appId));
      const [catalog,custom] = await db.insert(applicationStageDocumentsTable).values(
        ["passport","individual letter"].map((fileName,i) => ({
          applicationId:appId, stage, fileName, uploadedByRole:"admin", uploadedBy:branchAdmin.id,
          actionTargetStageKey:"missing_docs",isMissingDocNote:true,isCustom:i===1,
        }))).returning();
      const note = async (id:number) => (await pool.query(
        "SELECT fulfilled_at,responded_at,responded_document_id FROM application_stage_documents WHERE id=$1",[id])).rows[0];
      const state = async () => (await pool.query("SELECT stage FROM applications WHERE id=$1",[appId])).rows[0].stage;
      const review = (id:number,status="approved") => call("PATCH","/api/documents/"+id,{status},true);
      const notePath = "/api/applications/"+appId+"/missing-doc-notes/"+catalog.id;
      const upload = async (ticket:typeof catalog) => {
        const response = await fetch(entry.list,{method:"POST",headers:{"x-branch-admin":"1","content-type":"application/json"},
          body:JSON.stringify({stage,fileName:"proof.pdf",fileUrl:"https://example.invalid/proof.pdf",
            documentNameOverride:ticket.fileName,respondingToNoteId:ticket.id})});
        assert.equal(response.status,201,await response.clone().text());
        const uploaded = await response.json();
        assert.equal(uploaded.reviewStatus,"pending");
        assert.equal(uploaded.allowUploadTransition,false);
        const result = (await pool.query("SELECT id,status,reviewed_by FROM documents WHERE application_id=$1 AND source_stage_document_id=$2",[appId,uploaded.id])).rows[0];
        assert.equal(result.status,"pending");assert.equal(result.reviewed_by,null);
        const request = await note(ticket.id);
        assert.ok(request.responded_at);assert.equal(request.responded_document_id,result.id);assert.equal(request.fulfilled_at,null);
        return result.id as number;
      };
      const before = branchAdmin.permissionOverrides as Record<string,boolean> | null;
      await db.update(usersTable).set({permissionOverrides:{...before,"documents.verify":false}}).where(eq(usersTable.id,branchAdmin.id));
      try {
        const rejected = await upload(catalog);
        const deny = await fetch(origin+notePath,{method:"PATCH",headers:{"x-branch-admin":"1","content-type":"application/json"},body:JSON.stringify({fulfilled:true})});
        assert.equal(deny.status,403);
        assert.equal((await call("PATCH",notePath,{fulfilled:true},true)).status,409);
        assert.equal((await call("PATCH",notePath,{fulfilled:false},true)).status,200);
        assert.equal((await note(catalog.id)).responded_document_id,rejected);
        const deniedReview=await fetch(origin+"/api/documents/"+rejected,{method:"PATCH",headers:{"x-branch-admin":"1","content-type":"application/json"},body:JSON.stringify({status:"approved"})});
        assert.equal(deniedReview.status,403);
        assert.equal((await review(rejected,"rejected")).status,200);
        assert.deepEqual(await note(catalog.id),{fulfilled_at:null,responded_at:null,responded_document_id:null});
        const first = await upload(catalog);
        const second = await upload(custom);
        assert.equal(await db.transaction(tx=>waitingForDocumentApproval(tx,appId,target.key)),true);
        assert.equal(await state(),"missing_docs");
        assert.equal((await review(first)).status,200);
        assert.ok((await note(catalog.id)).fulfilled_at);
        assert.equal((await note(custom.id)).fulfilled_at,null);
        assert.equal(await reEvaluateMandatoryDocs(appId,admin.id),false);
        assert.equal(await state(),"missing_docs");

        const fn = "test_review_" + run.replaceAll("-","");
        await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='auto_stage_advance_missing_docs_fulfilled' THEN RAISE EXCEPTION 'TEST INJECTED'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
        try {
          assert.equal((await review(second)).status,500);
          assert.equal((await note(custom.id)).fulfilled_at,null);
          assert.equal((await pool.query("SELECT status FROM documents WHERE id=$1",[second])).rows[0].status,"pending");
          assert.equal(await state(),"missing_docs");
        } finally { await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`); }
        const reviews = await Promise.all([review(second),review(second)]);
        assert.ok(reviews.some(r=>r.status===200));assert.ok(reviews.every(r=>[200,409].includes(r.status)));
        assert.ok((await note(custom.id)).fulfilled_at);
        assert.equal(await state(),target.key);
        assert.equal(await db.transaction(tx=>waitingForDocumentApproval(tx,appId,stage)),false);
        const audit = (await pool.query("SELECT user_id,changes FROM audit_logs WHERE action='auto_stage_advance_missing_docs_fulfilled' AND resource_id=$1",[appId])).rows;
        assert.equal(audit.length,1);assert.equal(audit[0].user_id,admin.id);
        assert.equal(JSON.parse(audit[0].changes).documentId,second);
        assert.equal(JSON.parse(audit[0].changes).branchId,branchA.id);
      } finally {
        await db.update(usersTable).set({permissionOverrides:before}).where(eq(usersTable.id,branchAdmin.id));
      }
    });
    await t.test("a pending mandatory response and an approved sibling cannot start a parked application", async () => {
      const { eq } = await import("drizzle-orm");
      const { catalogOptionsTable,degreeDocumentRequirementsTable } = await import("@workspace/db");
      const { reEvaluateMandatoryDocs } = await import("../src/lib/mandatoryDocs");
      const [student] = await db.insert(studentsTable).values({
        firstName:"TEST review",lastName:run,branchId:branchA.id,assignedToId:staff.id,
      }).returning();
      const degree = "degree-" + run.slice(0,8);
      const [opt] = await db.insert(catalogOptionsTable).values({category:"degree",value:degree}).returning();
      await db.insert(degreeDocumentRequirementsTable).values({catalogOptionId:opt.id,documentType:"passport",mandatory:true});
      const primary = await stageFile(student.id);
      const sibling = await stageFile(student.id);
      const appId = primary.application.id;
      await db.update(applicationsTable).set({level:degree,stage:"missing_docs"}).where(eq(applicationsTable.id,appId));
      const [pending] = await db.insert(documentsTable).values([
        {studentId:student.id,applicationId:appId,type:"passport",name:"Test",fileUrl:"https://example.invalid/test",status:"pending"},
        {studentId:student.id,applicationId:sibling.application.id,type:"passport",name:"Test",fileUrl:"https://example.invalid/test",status:"approved"},
        {studentId:student.id,type:"other",name:"Other",fileUrl:"https://example.invalid/other",status:"approved"},
      ]).returning();
      assert.equal(await reEvaluateMandatoryDocs(appId,admin.id),false);
      const url = "/api/documents/"+pending.id;
      assert.equal((await call("PATCH",url,{fileUrl:"https://example.invalid/new",status:"approved"},true)).status,409);
      const reviewTarget={ studentId:student.id,applicationId:appId,type:pending.type,updatedAt:pending.updatedAt.toISOString() };
      assert.equal((await call("PATCH",url,{status:"approved",reviewTarget:{...reviewTarget,studentId:own.id}},true)).status,409);
      assert.equal((await call("PATCH",url,{status:"approved",reviewTarget},true)).status,200);
      assert.equal((await call("PATCH",url,{status:"rejected",reviewTarget},true)).status,409);
      assert.equal(await reEvaluateMandatoryDocs(appId,admin.id),true);
      assert.equal(await reEvaluateMandatoryDocs(appId,admin.id),false);
      const approval = (await pool.query("SELECT reviewed_by,status FROM documents WHERE id=$1",[pending.id])).rows[0];
      assert.deepEqual(approval,{reviewed_by:admin.id,status:"approved"});
    });
    await t.test("stage upload stops when another visible student becomes the owner during validation", async () => {
      const { pipelineStagesTable } = await import("@workspace/db");
      const entry = await stageFile();
      const stage = "owner-" + run.slice(0,8);
      await db.insert(pipelineStagesTable).values({key:stage,label:"Test",entityType:"application",uploadPermissionLevel:"admin_only"});
      const [second] = await db.insert(studentsTable).values({branchId:branchA.id,firstName:"Another",lastName:run}).returning();
      const blocker = await pool.connect();
      let pending: Promise<Response> | undefined;
      let open = false;
      try {
        await blocker.query("BEGIN"); open = true;
        await blocker.query("SELECT id FROM applications WHERE id=$1 FOR UPDATE",[entry.application.id]);
        pending = fetch(entry.list,{method:"POST",headers:{"x-branch-admin":"1","content-type":"application/json"},
          body:JSON.stringify({stage,fileName:"fixture.pdf",fileUrl:"https://example.invalid/review.pdf"})});
        let waiting = false;
        for (let i=0;i<100;i++) {
          const result = await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%applications%') waiting");
          if (result.rows[0].waiting) {waiting=true;break;}
          await delay(25);
        }
        assert.ok(waiting,"expected stage registration to wait on the application");
        await blocker.query("UPDATE applications SET student_id=$1 WHERE id=$2",[second.id,entry.application.id]);
        await blocker.query("COMMIT");open=false;
        assert.equal((await pending).status,403);
        assert.equal((await pool.query("SELECT count(*)::int n FROM application_stage_documents WHERE application_id=$1 AND stage=$2",[entry.application.id,stage])).rows[0].n,0);
        assert.equal((await pool.query("SELECT count(*)::int n FROM documents WHERE application_id=$1",[entry.application.id])).rows[0].n,0);
        assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource_id=$1 AND action='upload_stage_document'",[entry.application.id])).rows[0].n,0);
      } finally {
        if (open) await blocker.query("ROLLBACK");
        blocker.release();
        if (pending) await pending;
      }
    });
    for (const op of ["change-branch", "download-file", "edit-file", "delete-file", "replace-notes", "fulfill-note", "delete-note"] as const)
    await t.test(`stage ${op} stops after a branch or visible student change during the write`, async () => {
      const entry = await stageFile();
      const { pipelineStagesTable } = await import("@workspace/db");
      const [nextOwner] = await db.insert(studentsTable).values({branchId: branchA.id, firstName: "Second", lastName: run}).returning();
      const key = "r-" + randomUUID().slice(0,8);
      await db.insert(pipelineStagesTable).values({ key, label: "Test", entityType: "application", uploadPermissionLevel: "admin_only" });
      const [note] = await db.insert(applicationStageDocumentsTable).values({
        applicationId: entry.application.id, stage: key, fileName: "Original", isCustom: true,
        uploadedBy: branchAdmin.id, uploadedByRole: "admin", isMissingDocNote: true,
      }).returning();
      const notes = entry.list.replace("stage-documents", "missing-doc-notes");
      const url = op === "replace-notes" ? notes : op.endsWith("-note") ? notes + "/" + note.id : entry.url;
      const method = op === "download-file" ? "GET" : op === "replace-notes" ? "POST" : op.startsWith("delete-") ? "DELETE" : "PATCH";
      const body = method === "DELETE" || method === "GET" ? undefined : JSON.stringify(op === "replace-notes" ?
        { stage: key, items: [{ customTitle: "Replacement" }] } : op === "fulfill-note" ? { fulfilled: true } : { validUntil: "2028-01-01" });
      const blocker = await pool.connect();
      let pending: Promise<Response> | undefined;
      let open = false;
      try {
        await blocker.query("BEGIN"); open = true;
        await blocker.query("SELECT id FROM applications WHERE id=$1 FOR UPDATE", [entry.application.id]);
        pending = fetch(op === "download-file" ? url + "/download" : url, { method, headers: { "x-branch-admin": "1", "content-type": "application/json" }, body });
        let waiting = false;
        for (let i = 0; i < 100; i++) {
          const result = await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%applications%') waiting");
          if (result.rows[0].waiting) { waiting = true; break; }
          await delay(25);
        }
        assert.ok(waiting, "stage edit must reach the real application lock");
        if (op === "change-branch") await blocker.query("UPDATE applications SET branch_id=$1 WHERE id=$2", [branchB.id, entry.application.id]);
        else await blocker.query("UPDATE applications SET student_id=$1 WHERE id=$2", [nextOwner.id, entry.application.id]);
        await blocker.query("COMMIT"); open = false;
        assert.equal((await pending).status, 403);
        const stored = await pool.query("SELECT id,valid_until,fulfilled_at FROM application_stage_documents WHERE application_id=$1 ORDER BY id", [entry.application.id]);
        assert.deepEqual(stored.rows, [entry.file.id, note.id].map(id => ({ id, valid_until: null, fulfilled_at: null })));
        assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE resource='application' AND resource_id=$1", [entry.application.id])).rows[0].n, 0);
      } finally {
        if (open) await blocker.query("ROLLBACK");
        blocker.release();
        if (pending) await pending;
      }
    });

    await t.test("view-only lists, individual responses and edits omit private file contents", async () => {
      const [record] = await db.insert(documentsTable).values({ studentId: own.id,
        name: "TEST metadata", type: "other", fileKey: "uploads/private-ref",
        fileUrl: "https://example.invalid/private-ref", fileData: "cHJpdmF0ZQ==",
        extractedData: "restricted", notes: "restricted" }).returning();
      const endpoint = "/api/documents/" + record.id;
      const headers = { "x-test-no-download": "1", "content-type": "application/json" };
      const check = (value: Record<string, unknown>) => {
        assert.equal(value.id, record.id);
        for (const key of ["fileData","fileKey","fileUrl","extractedData","notes"]) assert.equal(key in value, false, key);
      };
      const list = await fetch(origin + "/api/documents?studentId=" + own.id, { headers });
      assert.equal(list.status, 200);
      const listed = (await list.json() as Record<string, unknown>[]).find(row => row.id === record.id);
      assert.ok(listed); check(listed);
      const single = await fetch(origin + endpoint, { headers });
      assert.equal(single.status, 200); check(await single.json() as Record<string, unknown>);
      assert.equal((await fetch(origin + endpoint + "/download", { headers })).status, 403);
      assert.equal((await call("GET", endpoint, undefined, true)).body.fileData, record.fileData);

      // Even with stale full grants in the request, PATCH uses current persisted grants.
      await pool.query("UPDATE users SET permission_overrides=permission_overrides || $1::jsonb WHERE id=$2",
        [JSON.stringify({"documents.upload":true,"documents.download":false}),staff.id]);
      try {
        const edit = await call("PATCH", endpoint, { notes: "updated" });
        assert.equal(edit.status, 200); check(edit.body);
      } finally {
        await pool.query("UPDATE users SET permission_overrides=$1 WHERE id=$2", [staff.permissionOverrides,staff.id]);
      }
    });

    await t.test("atomic upload binding never reports a competing owner as successful", async () => {
      const { recordObjectOwner, callerOwnsObject, canAccessGenericObject } = await import("../src/lib/objectAuthz");
      const { objectOwnersTable, financialTransactionsTable } = await import("@workspace/db");
      const path = "uploads/" + randomUUID();
      assert.equal(await recordObjectOwner(path, null), false);
      const attempts = await Promise.all([recordObjectOwner("/objects/" + path, staff.id), recordObjectOwner(path, admin.id)]);
      assert.equal(attempts.filter(Boolean).length, 1);
      const [winner, loser] = attempts[0] ? [staff, admin] : [admin, staff];
      assert.ok(await recordObjectOwner(path, winner.id));
      assert.ok(await callerOwnsObject(winner.id, path));
      assert.equal(await callerOwnsObject(loser.id, path), false);
      const backfilled = "uploads/" + randomUUID();
      await db.insert(objectOwnersTable).values({objectKey:backfilled,uploadedBy:staff.id,sourcePriority:5});
      assert.equal(await recordObjectOwner(backfilled, admin.id), false);
      assert.ok(await recordObjectOwner(backfilled, staff.id));
      assert.ok(await canAccessGenericObject(staff, backfilled));
      await db.insert(financialTransactionsTable).values({type:"agent_payment", amount:"10", fileUrl:"/objects/" + backfilled});
      assert.equal(await canAccessGenericObject(staff, backfilled), false);
      assert.equal(await canAccessGenericObject(branchAdmin, backfilled), false);
      assert.ok(await canAccessGenericObject(admin, backfilled));
    });

    await t.test("assigned and unassigned records cannot cross the staff branch boundary", async () => {
      for (const student of [otherBranch, unassignedOtherBranch]) {
        const d = await doc(student.id);
        assert.equal((await call("GET", `/api/documents/${d.id}`)).status, 404);
        assert.equal((await call("GET", `/api/documents/${d.id}`, undefined, false, true)).status, 404);
        assert.equal((await call("GET", `/api/documents/${d.id}/download`)).status, 404);
        assert.equal((await call("GET", `/api/students/${student.id}/documents`)).status, 404);
        assert.equal((await call("GET", `/api/students/${student.id}/documents/${d.id}/download`)).status, 404);
        assert.equal((await call("GET", `/api/documents/download-zip/${student.id}`)).status, 404);
        assert.equal((await call("POST", `/api/documents/${d.id}/extract`, {})).status, 404);
        assert.equal((await call("DELETE", `/api/documents/${d.id}`)).status, 404);
        assert.equal((await row(d.id)).deleted_at, null);
        assert.equal((await call("GET", `/api/documents/${d.id}`, undefined, true)).status, 200);
        assert.ok(!(await call("GET", "/api/documents")).body.some((listed: any) => listed.id === d.id));
      }
    });
    await t.test("branch administrators cannot read or move another branch's documents", async () => {
      const d = await doc(otherBranch.id);
      const url = origin + "/api/documents/" + d.id;
      const headers = { "x-branch-admin": "1", "content-type": "application/json" };
      assert.equal((await fetch(url, { headers })).status, 404);
      assert.equal((await fetch(url, { headers, method: "PATCH", body: JSON.stringify({ studentId: own.id }) })).status, 404);
      const list = await fetch(origin + "/api/documents?studentId=" + otherBranch.id, { headers });
      assert.equal(list.status, 200); assert.deepEqual(await list.json(), []);
    });
    await t.test("private document responses cannot be reused from a browser cache", async () => {
      const d = await doc(); const r = await call("GET", `/api/documents/${d.id}`);
      assert.equal(r.status, 200); assert.match(r.cache ?? "", /no-store/);
      assert.equal((await call("GET", "/api/test-unrelated")).cache, null, "document middleware must not alter unrelated API caching");
    });
    await t.test("bulk IDs are bounded and validated completely before any deletion", async () => {
      for (const invalid of ["suffix", 1.5, true, {}, [1]]) {
        const d = await doc();
        const ids = [d.id, typeof invalid === "string" ? `${d.id}suffix` : invalid];
        assert.equal((await call("POST", "/api/documents/bulk-delete", { ids })).status, 400);
        assert.equal((await row(d.id)).deleted_at, null);
      }
      const d = await doc();
      assert.equal((await call("POST", "/api/documents/bulk-delete", { ids: Array(2001).fill(d.id) })).status, 400);
      assert.equal((await row(d.id)).deleted_at, null);
      assert.equal((await call("DELETE", `/api/documents/${d.id}suffix`)).status, 400);
      assert.equal((await row(d.id)).deleted_at, null);
    });
    await t.test("stale visibility, partial sets and mismatched applications cannot change documents", async () => {
      const [foreignOwner] = await db.insert(studentsTable).values({firstName:"TEST",lastName:run,branchId:branchA.id,assignedToId:admin.id}).returning();
      const denied = await doc(foreignOwner.id);
      const first = await doc();
      assert.equal((await call("DELETE", "/api/documents/"+denied.id, undefined, false, true)).status,403);
      assert.equal((await call("POST","/api/documents/bulk-delete",{ids:[first.id,denied.id]},false,true)).status,403);
      assert.equal((await call("POST","/api/documents/bulk-delete",{ids:[first.id,2147483647]})).status,404);
      const [app] = await db.insert(applicationsTable).values({studentId:own.id,branchId:branchB.id}).returning();
      const [wrong] = await db.insert(documentsTable).values({studentId:own.id,applicationId:app.id,name:"TEST",type:"other"}).returning();
      assert.equal((await call("POST","/api/documents/bulk-delete",{ids:[first.id,wrong.id]})).status,403);
      for (const item of [first,denied,wrong]) assert.equal((await row(item.id)).deleted_at,null);
    });
    await t.test("stage request replacements validate the complete list and current document catalog", async () => {
      const { pipelineStagesTable } = await import("@workspace/db");
      const entry = await stageFile();
      const key = "test-" + run.slice(0,8);
      await db.insert(pipelineStagesTable).values({key, label:"Test", entityType:"application", uploadPermissionLevel:"admin_only"});
      const path = "/api/applications/" + entry.application.id + "/missing-doc-notes";
      const send = (items: unknown) => call("POST",path,{stage:key,items},true);
      const first = await send([{customTitle:"Doc A"}]);
      assert.equal(first.status,200); assert.equal(first.body.length,1);
      const note = first.body[0].id;
      for (const bad of [null, {}, {documentType:"TEST-NOT-IN-CATALOG"}, {customTitle:"X",documentType:"passport"}])
        assert.equal((await send([{customTitle:"Doc B"},bad])).status,400);
      assert.equal((await call("PATCH",path+"/"+note,{fulfilled:"false"},true)).status,400);
      assert.equal((await call("DELETE",path+"/"+note+"bad",undefined,true)).status,400);
      const still = await pool.query("SELECT id,fulfilled_at FROM application_stage_documents WHERE id=$1",[note]);
      assert.equal(still.rows[0].fulfilled_at,null);
      const results = await Promise.all([send([{customTitle:"X"}]),send([{customTitle:"Y"}])]);
      assert.deepEqual(results.map(r => r.status),[200,200]);
      const final = await pool.query("SELECT id FROM application_stage_documents WHERE application_id=$1 AND stage=$2 AND is_missing_doc_note",[entry.application.id,key]);
      assert.equal(final.rowCount,1);
      assert.equal((await send([])).status,200);
    });
    await t.test("agency document authority is rechecked after reassignment and staff permission removal", async () => {
      const { agentsTable, agentBranchesTable } = await import("@workspace/db");
      const { getAgentVisibleIds } = await import("../src/lib/agentVisibility");
      const { lockDocumentActor, lockDocumentSubjects } = await import("../src/lib/documentWriteScope");
      const { WriteAuthorityChanged } = await import("../src/lib/writeAuthority");
      const [parent] = await db.insert(agentsTable).values({firstName:"TEST",lastName:run,status:"active"}).returning();
      const [child] = await db.insert(agentsTable).values({firstName:"TEST",lastName:run,status:"active",parentAgentId:parent.id}).returning();
      const [member] = await db.insert(usersTable).values({email:"agent-"+run+"@example.invalid",role:"agent_staff",isActive:true,
        managingAgentId:parent.id,agentStaffPermissions:["documents"]}).returning();
      const session = await fixtureSession(member);
      const req = {user:member,headers:{},cookies:session.cookies} as any;
      const check = (agentId: number) => db.transaction(async tx => {
        const grants = await lockDocumentActor(tx,req,[]);
        await lockDocumentSubjects(tx,req,grants,[{...own,agentId}]);
      });
      try {
        // No direct branch on this member. The parent needs a current branch link.
        await assert.rejects(check(child.id),WriteAuthorityChanged);
        await db.insert(agentBranchesTable).values({agentId:parent.id,branchId:branchA.id});
        await assert.rejects(check(child.id),WriteAuthorityChanged);
        await db.insert(agentBranchesTable).values({agentId:child.id,branchId:branchA.id});
        assert.ok((await getAgentVisibleIds(member.id,member.role)).includes(child.id));
        await check(child.id);
        await pool.query("UPDATE agents SET parent_agent_id=NULL WHERE id=$1",[child.id]);
        await assert.rejects(check(child.id),WriteAuthorityChanged);
        await check(parent.id);
        await pool.query("DELETE FROM agent_branches WHERE agent_id=$1 AND branch_id=$2",[parent.id,branchA.id]);
        await assert.rejects(check(parent.id),WriteAuthorityChanged);
        await db.insert(agentBranchesTable).values({agentId:parent.id,branchId:branchA.id});
        await check(parent.id);
        await pool.query("UPDATE users SET agent_staff_permissions='[]' WHERE id=$1",[member.id]);
        await assert.rejects(check(parent.id),WriteAuthorityChanged);
      } finally { await session.close(); }
    });
    for (const bulk of [false, true]) await t.test(`${bulk ? "bulk" : "single"} delete cannot follow a concurrent ownership move`, async () => {
      const d = await doc(), peer = await doc();
      const blocker = await pool.connect(); let open = false; let pending: Promise<any> | undefined;
      try {
        await blocker.query("BEGIN"); open = true;
        await blocker.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [d.id]);
        pending = bulk ? call("POST", "/api/documents/bulk-delete", { ids: [d.id, peer.id] }) : call("DELETE", `/api/documents/${d.id}`);
        let waiting = false;
        for (let i = 0; i < 80; i++) {
          const q = await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%documents%') waiting");
          if (q.rows[0].waiting) { waiting = true; break; } await delay(25);
        }
        assert.ok(waiting, "request must reach a real PostgreSQL lock wait");
        await blocker.query("UPDATE documents SET student_id=$1 WHERE id=$2", [otherBranch.id, d.id]);
        await blocker.query("COMMIT"); open = false;
        const r = await pending; assert.equal(r.status, 409);
        assert.equal((await row(d.id)).student_id, otherBranch.id);
        assert.equal((await row(d.id)).deleted_at, null);
        assert.equal((await row(peer.id)).deleted_at, null, "a rejected bulk command must roll back every member");
      } finally { if (open) await blocker.query("ROLLBACK"); blocker.release(); if (pending) await pending; }
    });
    await t.test("audit failure rolls back both single and bulk deletes", async () => {
      const fn = `test_doc_audit_${run.replaceAll("-", "")}`;
      await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('delete_document','bulk_delete_documents') THEN RAISE EXCEPTION 'TEST AUDIT FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      try {
        for (const bulk of [false, true]) {
          const d = await doc(), peer = await doc();
          const r = bulk ? await call("POST", "/api/documents/bulk-delete", { ids: [d.id, peer.id] }) : await call("DELETE", `/api/documents/${d.id}`);
          assert.equal(r.status, 500); assert.equal((await row(d.id)).deleted_at, null); assert.equal((await row(peer.id)).deleted_at, null);
        }
      } finally { await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`); }
    });
    for (const op of ["bulk", "delete", "patch"]) await t.test(`${op} rechecks a concurrent student branch transfer`, async () => {
      const d = await doc(); const blocker = await pool.connect(); let open = false; let pending: Promise<any> | undefined;
      try {
        await blocker.query("BEGIN"); open = true;
        await blocker.query("SELECT id FROM students WHERE id=$1 FOR UPDATE", [own.id]);
        pending = op === "patch" ? call("PATCH", `/api/documents/${d.id}`, { name: "bound" })
          : op === "bulk" ? call("POST", "/api/documents/bulk-delete", { ids: [d.id] }) : call("DELETE", `/api/documents/${d.id}`);
        let waiting = false;
        for (let i = 0; i < 80; i++) {
          const q = await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%students%') waiting");
          if (q.rows[0].waiting) { waiting = true; break; } await delay(25);
        }
        assert.ok(waiting, "request must lock the authorized student binding");
        await blocker.query("UPDATE students SET branch_id=$1 WHERE id=$2", [branchB.id, own.id]);
        await blocker.query("COMMIT"); open = false;
        assert.equal((await pending).status, 409); assert.equal((await row(d.id)).deleted_at, null);
      } finally {
        if (open) await blocker.query("ROLLBACK"); blocker.release(); if (pending) await pending;
        await pool.query("UPDATE students SET branch_id=$1 WHERE id=$2", [branchA.id, own.id]);
      }
    });
    await t.test("orphan cleanup requires super admin and assigned staff cannot use a branchless record", async () => {
      const orphan = (await db.insert(documentsTable).values({ name: "TEST ORPHAN", type: "other" }).returning())[0];
      assert.equal((await call("DELETE", `/api/documents/${orphan.id}`)).status, 403);
      assert.equal((await row(orphan.id)).deleted_at, null);
      assert.equal((await call("DELETE", `/api/documents/${orphan.id}`, undefined, true)).status, 204);
      const [global] = await db.insert(studentsTable).values({ firstName: "TEST", lastName: run, assignedToId: staff.id }).returning();
      const d = await doc(global.id);
      assert.equal((await call("GET", `/api/documents/${d.id}`)).status, 404);
      assert.equal((await call("DELETE", `/api/documents/${d.id}`)).status, 404);
      assert.equal((await row(d.id)).deleted_at, null);
      const [otherAssigned] = await db.insert(studentsTable).values({ firstName: "TEST", lastName: run, assignedToId: admin.id, branchId: branchA.id }).returning();
      const other = await doc(otherAssigned.id);
      assert.equal((await call("GET", `/api/documents/${other.id}`)).status, 403);
      assert.equal((await call("GET", `/api/documents/${other.id}`, undefined, false, true)).status, 200);
    });
    await t.test("authorized single and deduplicated bulk deletes retain atomic audit receipts", async () => {
      const d = await doc();
      assert.equal((await call("DELETE", `/api/documents/${d.id}`)).status, 204);
      assert.ok((await row(d.id)).deleted_at);
      assert.equal((await pool.query("SELECT count(*)::int n FROM audit_logs WHERE action='delete_document' AND resource_id=$1", [d.id])).rows[0].n, 1);
      assert.equal((await pool.query("SELECT changes::jsonb->>'branchId' b FROM audit_logs WHERE action='delete_document' AND resource_id=$1",[d.id])).rows[0].b,String(branchA.id));
      const a = await doc(), b = await doc();
      const r = await call("POST", "/api/documents/bulk-delete", { ids: [a.id, b.id, a.id] });
      assert.equal(r.status, 200); assert.equal(r.body.deleted, 2);
      assert.ok((await row(a.id)).deleted_at); assert.ok((await row(b.id)).deleted_at);
    });
  } finally { await new Promise<void>(r => server.close(() => r())); await Promise.all(sessions.map(session => session.close())); await feedBus.shutdown(); await pool.end(); }
});
