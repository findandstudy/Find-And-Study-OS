import { fixtureSession } from "./privileged-write-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");

test("real document routes: atomic receipts and bounded complete exports", async t => {
  const { db, pool, branchesTable, usersTable, leadsTable, studentsTable, documentsTable, applicationsTable, applicationStageDocumentsTable } = await import("@workspace/db");
  assert.equal((await pool.query("SELECT current_database() n")).rows[0].n, "fasos_apply_local");
  const { default: express } = await import("express");
  const { default: router } = await import("../src/routes/documents");
  const { operationalErrorHandler, setOperationalLogTestSink } = await import("../src/lib/operationalLog");
  const { documentExportSnapshot } = await import("../src/lib/documentExport");
  const { documentOperationWorkerSnapshot } = await import("../src/lib/documentOperationWorker");
  const { feedBus } = await import("../src/lib/feedBus");
  const run = randomUUID(), logs: unknown[] = [];
  const restore = setOperationalLogTestSink(r => logs.push(r));
  const [admin] = await db.insert(usersTable).values({ email: `TEST-${run}@findandstudy.com`, role: "super_admin", isActive: true }).returning();
  const [branch] = await db.insert(branchesTable).values({ name: "TEST "+run }).returning();
  const [student] = await db.insert(studentsTable).values({ branchId: branch.id, firstName: "TEST", lastName: run }).returning();
  const session = await fixtureSession(admin);
  const { default: leadRouter } = await import("../src/routes/leads");
  let principal = { actor: admin, session };
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.user = principal.actor as any; req.cookies = principal.session.cookies; next(); }); app.use("/api", router, leadRouter); app.use(operationalErrorHandler);
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  async function call(method: string, path: string, body?: unknown) {
    return fetch(origin + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  const body = { studentId: student.id, name: "TEST private-passport-SECRET", type: "other", fileUrl: "https://example.invalid/private-SECRET", notes: "private-note-SECRET" };
  const [old] = await db.insert(documentsTable).values({ ...body, status: "pending" }).returning();
  const fn = `test_doc_atomic_${run.replaceAll("-", "")}`;
  try {
    const [application] = await db.insert(applicationsTable).values({branchId:branch.id,studentId:student.id}).returning();
    const [request] = await db.insert(applicationStageDocumentsTable).values({applicationId:application.id,stage:"inquiry",fileName:"TEST CUSTOM",isMissingDocNote:true,isCustom:true,uploadedByRole:"super_admin",uploadedBy:admin.id}).returning();
    await t.test("lead documents keep the owner, session, branch and file grants through registration", async () => {
      const { eq } = await import("drizzle-orm");
      const { ObjectStorageService } = await import("../src/lib/objectStorage");
      const { recordObjectOwner } = await import("../src/lib/objectAuthz");
      const { issueUploadGrant, finalizeUploadGrant } = await import("../src/lib/uploadGrant");
      const [away] = await db.insert(branchesTable).values({ name: "Other " + run }).returning();
      const [operator] = await db.insert(usersTable).values({ email: run + "@example.invalid", branchId:branch.id,
        role:"admin", emailVerified:true, isActive:true, permissionOverrides:{"documents.download":false} }).returning();
      const local = await fixtureSession(operator);
      const [own, other, mismatch] = await db.insert(leadsTable).values([branch.id, away.id, branch.id].map(branchId => ({
        firstName:"Synthetic", lastName:run, branchId, assignedToId:operator.id,
      }))).returning();
      const [another] = await db.insert(studentsTable).values({branchId:away.id,firstName:"Other",lastName:run}).returning();
      await db.update(leadsTable).set({convertedStudentId:another.id}).where(eq(leadsTable.id,mismatch.id));
      const [head] = await db.insert(documentsTable).values({leadId:own.id,name:"TEST private",type:"passport",
        fileData:"cHJpdmF0ZQ==",fileUrl:"https://example.invalid/private",fileKey:"private-synthetic"}).returning();
      await db.insert(documentsTable).values({leadId:own.id,studentId:another.id,name:"Mismatch",type:"other",fileData:"eA=="});
      const url = (id:number) => "/api/leads/" + id + "/documents";
      const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==","base64");
      const fileKey="/objects/student-documents/TEST-lead-" + run + ".png";
      const upload = { type:"passport", fileKey, mimeType:"image/png", sizeBytes:png.length };
      await new ObjectStorageService().overwriteObjectBuffer(fileKey,png,"image/png");
      assert.ok(await recordObjectOwner(fileKey,operator.id));
      const grant = {objectPath:fileKey,uploadedBy:operator.id};
      assert.ok(await issueUploadGrant({...grant,expectedSize:png.length,expectedContentType:"image/png"}));
      assert.ok((await finalizeUploadGrant({...grant,declaredSize:png.length,declaredContentType:"image/png",bytes:png,contentType:"image/png"})).ok);
      const status = async () => (await pool.query("SELECT status FROM object_upload_grants WHERE object_key=$1",[fileKey.slice(9)])).rows[0].status;
      const hidden = (row:Record<string,unknown>) => {
        for (const k of ["fileData","fileKey","fileUrl","sourceAttachmentId"]) assert.ok(!Object.hasOwn(row,k),k);
      };
      try {
        principal = { actor: operator, session: local };
        const list = await call("GET",url(own.id));
        assert.equal(list.status,200); assert.match(list.headers.get("Cache-Control") ?? "",/no-store/);
        const rows = await list.json(); assert.deepEqual(rows.map((x:any)=>x.id),[head.id]); hidden(rows[0]);
        for (const id of [other.id,mismatch.id]) {
          assert.equal((await call("GET",url(id))).status,403);
          assert.equal((await call("POST",url(id),upload)).status,404);
        }
        // Keep the original authenticated principal while revoking the live grant.
        await db.update(usersTable).set({permissionOverrides:{"documents.view":false,"documents.upload":false}}).where(eq(usersTable.id,operator.id));
        assert.equal((await call("GET",url(own.id))).status,403);
        assert.equal((await call("POST",url(own.id),upload)).status,403);
        assert.equal(await status(),"FINALIZED");
        assert.equal((await db.select().from(documentsTable).where(eq(documentsTable.id,head.id)))[0].deletedAt,null);
        await db.update(usersTable).set({permissionOverrides:{"documents.download":false}}).where(eq(usersTable.id,operator.id));
        const uploaded = await call("POST",url(own.id),upload);
        assert.equal(uploaded.status,201);
        const row = await uploaded.json(); hidden(row);
        const receipt = (await pool.query("SELECT changes FROM audit_logs WHERE resource_id=$1 AND action='create_document'",[row.id])).rows;
        assert.equal(receipt.length,1);
        assert.deepEqual(JSON.parse(receipt[0].changes),{branchId:branch.id,leadId:own.id,studentId:null});
        assert.equal(await status(),"CONSUMED");
        assert.equal((await call("POST",url(own.id),upload)).status,409);
      } finally {
        principal = { actor:admin, session }; await local.close();
      }
    });
    await t.test("audit insertion failure rolls back create, retirement and patch", async () => {
      const before = (await pool.query("SELECT row_to_json(d)::text v FROM documents d WHERE student_id=$1 ORDER BY id", [student.id])).rows;
      await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('create_document','update_document') THEN RAISE EXCEPTION 'private-sql-SECRET'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      try {
        for (const [method,path,payload] of [["POST","/api/documents",body],["PATCH",`/api/documents/${old.id}`,{notes:"changed-SECRET",status:"approved"}]] as const) {
          const r = await call(method,path,payload); assert.equal(r.status,500); assert.ok(!(await r.text()).includes("SECRET"));
          assert.deepEqual((await pool.query("SELECT row_to_json(d)::text v FROM documents d WHERE student_id=$1 ORDER BY id", [student.id])).rows,before);
        }
        const scoped=await call("POST","/api/documents",{...body,applicationId:application.id,respondingToNoteId:request.id});
        assert.equal(scoped.status,500);
        assert.deepEqual((await pool.query("SELECT row_to_json(d)::text v FROM documents d WHERE student_id=$1 ORDER BY id",[student.id])).rows,before);
        const note=(await pool.query("SELECT responded_at,responded_document_id FROM application_stage_documents WHERE id=$1",[request.id])).rows[0];
        assert.deepEqual(note,{responded_at:null,responded_document_id:null});
        const { ObjectStorageService } = await import("../src/lib/objectStorage");
        const { recordObjectOwner } = await import("../src/lib/objectAuthz");
        const { issueUploadGrant, finalizeUploadGrant } = await import("../src/lib/uploadGrant");
        const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==","base64");
        const objectPath=`/objects/student-documents/TEST-${run}.png`;
        const storage=new ObjectStorageService(); await storage.overwriteObjectBuffer(objectPath,png,"image/png");
        assert.ok(await recordObjectOwner(objectPath,admin.id));
        assert.ok(await issueUploadGrant({objectPath,uploadedBy:admin.id,expectedSize:png.length,expectedContentType:"image/png"}));
        assert.ok((await finalizeUploadGrant({objectPath,uploadedBy:admin.id,declaredSize:png.length,declaredContentType:"image/png",bytes:png,contentType:"image/png"})).ok);
        const registered=await call("POST","/api/documents",{studentId:student.id,name:"TEST PASSPORT",type:"passport",fileKey:objectPath,mimeType:"image/png",sizeBytes:png.length});
        assert.equal(registered.status,500,await registered.text());
        const grant=(await pool.query("SELECT status,consumed_at FROM object_upload_grants WHERE object_key=$1",[objectPath.slice(9)])).rows[0];
        assert.deepEqual(grant,{status:"FINALIZED",consumed_at:null});
        assert.deepEqual((await storage.getObjectEntityFile(objectPath).then(f=>f.download()))[0],png);
        assert.deepEqual((await pool.query("SELECT row_to_json(d)::text v FROM documents d WHERE student_id=$1 ORDER BY id",[student.id])).rows,before);
        assert.ok(!JSON.stringify(logs).includes("SECRET"));
      } finally { await pool.query(`DROP TRIGGER ${fn} ON audit_logs; DROP FUNCTION ${fn}()`); }
    });
    await t.test("successful create and edit retain one audit without private payloads", async () => {
      const created = await call("POST","/api/documents",body); assert.equal(created.status,201); const d = await created.json() as any;
      assert.equal((await call("PATCH",`/api/documents/${d.id}`,{notes:"changed-SECRET"})).status,200);
      const receipts = (await pool.query("SELECT action,changes FROM audit_logs WHERE resource='document' AND resource_id=$1 ORDER BY id",[d.id])).rows;
      assert.deepEqual(receipts.map(r=>r.action),["create_document","update_document"]); assert.ok(!JSON.stringify(receipts).includes("SECRET"));
    });
    let pdfIds: number[] = [];
    await t.test("PDF route preserves order and serves a complete private ZIP", async () => {
      const pdfA=await PDFDocument.create(); pdfA.addPage([111,222]); const pdfB=await PDFDocument.create(); pdfB.addPage([333,444]);
      for (const [n,pdf] of [pdfA,pdfB].entries()) pdfIds.push((await db.insert(documentsTable).values({studentId:student.id,name:`TEST-${n}.pdf`,type:"test-export",mimeType:"application/pdf",fileData:Buffer.from(await pdf.save()).toString("base64")}).returning())[0].id);
      const r=await call("POST","/api/documents/merge-pdf",{documentIds:[pdfIds[1],pdfIds[0]]}); assert.equal(r.status,200,await (r.status===200?Promise.resolve(""):r.text()));
      const merged=await PDFDocument.load(await r.arrayBuffer()); assert.deepEqual(merged.getPages().map(p=>p.getWidth()),[333,111]);
      assert.match(r.headers.get("cache-control")||"",/no-store/);
      const zip=await call("GET",`/api/documents/download-zip/${student.id}`); assert.equal(zip.status,200); const bytes=Buffer.from(await zip.arrayBuffer());
      const end=bytes.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06])); assert.ok(end>0); assert.equal(bytes.readUInt16LE(end+10),2);
    });
    await t.test("limits, malformed IDs and missing files fail before partial output", async () => {
      assert.equal((await call("POST","/api/documents/merge-pdf",{documentIds:Array(21).fill(pdfIds[0])})).status,413);
      assert.equal((await call("POST","/api/documents/merge-pdf",{documentIds:[pdfIds[0],`${pdfIds[1]}suffix`]})).status,400);
      await db.insert(documentsTable).values({studentId:student.id,name:"missing.pdf",type:"test-export",mimeType:"application/pdf",fileKey:"TEST-absent-object"});
      const failed=await call("GET",`/api/documents/download-zip/${student.id}`); assert.equal(failed.status,404); assert.match(failed.headers.get("content-type")||"",/json/);
      assert.equal(documentExportSnapshot().active,0); assert.equal(documentExportSnapshot().reservedBytes,0); assert.equal(documentOperationWorkerSnapshot().active,0);
    });
    await t.test("51 stored files are rejected as a whole before ZIP processing", async () => {
      const [many] = await db.insert(studentsTable).values({branchId:branch.id,firstName:"TEST",lastName:run}).returning();
      await db.insert(documentsTable).values(Array.from({length:51},(_,i)=>({studentId:many.id,name:`TEST-${i}`,type:"other",fileData:"eA=="})));
      const r=await call("GET",`/api/documents/download-zip/${many.id}`); assert.equal(r.status,413); assert.equal((await r.json() as any).code,"DOCUMENT_OPERATION_LIMIT");
      assert.equal(documentExportSnapshot().active,0);
    });
  } finally { restore(); await new Promise<void>(r=>server.close(()=>r())); await feedBus.shutdown(); await session.close(); await pool.end(); }
});
