import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import express from "express";
import { and, eq, sql } from "drizzle-orm";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE,"1");
for(const [key,value] of Object.entries({ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,branchesTable,applicationsTable,usersTable,studentsTable,documentsTable,universitiesTable,programsTable,portalUniversitiesTable,portalSubmissionsTable,documentProfileReviewsTable,auditLogsTable}=await import("@workspace/db");
const {autoFillMissingProfileFromPassport,autoSyncProfileIdentityFromPassport,autoRepairInvalidProfileDatesFromPassport,verifyStudentIdentityAgainstPassport}=await import("../src/lib/portalProfileAutoExtract");
const {autoFillMissingAddressCity}=await import("../src/lib/portalAddressAutoExtract");
const {autoFillMissingBirthCityFromDocuments}=await import("../src/lib/portalBirthCityAutoExtract");
const {default:intakeRouter}=await import("../src/routes/student-document-intake");
const {getSession,createSession}=await import("../src/lib/replitAuth");
const {feedBus}=await import("../src/lib/feedBus");
const tag=randomUUID().replaceAll("-","").slice(0,12),checks:string[]=[];
const oldPassport="O"+tag.slice(0,7).toUpperCase(),newPassport="N"+tag.slice(0,7).toUpperCase(),otherPassport="T"+tag.slice(0,7).toUpperCase();
const ident=await pool.query("SELECT current_database() name,current_user role");assert.deepEqual(ident.rows[0],{name:"fasos_apply_local",role:"fas_migrator"});
const {WriteAuthorityChanged}=await import("../src/lib/writeAuthority");
const {portalQueueTarget}=await import("../src/lib/portalQueueScope");
const [branch,otherBranch]=await db.insert(branchesTable).values([{name:"Review "+tag},{name:"Other "+tag}]).returning();
const actors=await db.insert(usersTable).values(["staff","student"].map((role,i)=>({role,branchId:branch.id,isActive:true,emailVerified:true,email:`test-portal-review-${tag}-${i}@findandstudy.com`,firstName:"KEEP",lastName:"STUDENT"}))).returning();
const [student,other]=await db.insert(studentsTable).values([{branchId:branch.id,userId:actors[1].id,assignedToId:actors[0].id,firstName:"KEEP",lastName:"STUDENT",passportNumber:oldPassport,dateOfBirth:"2000-01-01",passportIssueDate:"2020-01-01",passportExpiry:"2030-01-01",nationality:"Pakistan",address:"GUJRAT",addressCity:null,cityOfBirth:null,gender:null,gpa:"3 / 4",highSchool:"KEEP SCHOOL"},{branchId:otherBranch.id,assignedToId:actors[0].id,firstName:"OTHER",lastName:"OWNER",passportNumber:otherPassport}]).returning();
const proof={firstName:"NEW",lastName:"NAME",passportNumber:newPassport,identityConfidence:"high",confidence:"high",cityOfBirth:"Lahore",cityOfBirthConfidence:"high",dateOfBirth:"1999-01-01",passportIssueDate:"2021-01-01",passportExpiry:"2031-01-01"};
const [document]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST passport.png",type:"passport",fileData:"OPAQUE INTENTIONALLY NOT AN IMAGE",mimeType:"image/png",status:"pending",confidenceScore:1,extractedData:JSON.stringify(proof)}).returning();
const sessions=await Promise.all(actors.map(user=>createSession({user:user as any,access_token:"TEST ONLY"},user.id)));
const request={user:actors[0],headers:{},cookies:{sid:sessions[0]}} as unknown as express.Request;
const options={studentId:student.id,actorUserId:actors[0].id,authority:{draft:"applications" as const,request}};
const original=await db.select().from(studentsTable).where(eq(studentsTable.id,student.id));
const originalDoc=await db.select().from(documentsTable).where(eq(documentsTable.id,document.id));
const realFetch=globalThis.fetch;let externalAttempts=0,base="";
globalThis.fetch=(async(url,init)=>{if(base&&new URL(String(url)).origin===base)return realFetch(url,init);externalAttempts++;throw new Error("EXTERNAL_CALL_FORBIDDEN");}) as typeof fetch;
const check=(name:string,actual:unknown,expected:unknown)=>{assert.deepEqual(actual,expected,name);checks.push(name);};
let server:ReturnType<typeof express.application.listen>|undefined;
try{
 for(const filename of ["portalProfileAutoExtract.ts","portalAddressAutoExtract.ts","portalBirthCityAutoExtract.ts"]){const source=readFileSync(new URL(`../src/lib/${filename}`,import.meta.url),"utf8");assert.doesNotMatch(source,/\.update\(studentsTable\)|\.update\(documentsTable\)|messages\.create|loadDocumentBytes|getDocumentAiConnection/);}
 checks.push("legacy readiness adapters cannot write profiles, documents or invoke providers");
 for(const candidate of [
   {...options,authority:undefined},
   {...options,actorUserId:actors[1].id},
   {...options,studentId:other.id},
   {...options,authority:{...options.authority,request:{...request,cookies:{sid:sessions[1]}} as express.Request}},
   {...options,authority:{...options.authority,request:{...request,impersonatedSession:true} as unknown as express.Request}},
 ]){
   await assert.rejects(autoSyncProfileIdentityFromPassport(candidate),WriteAuthorityChanged);
   await assert.rejects(autoFillMissingBirthCityFromDocuments(candidate),WriteAuthorityChanged);
 }
 checks.push("passport and birth city deny missing binding, changed actor, cross-branch, wrong session and delegation");
 const [application,otherApp]=await db.insert(applicationsTable).values([1,2].map(()=>({studentId:student.id,branchId:branch.id,assignedToId:actors[0].id}))).returning();
 const target=await portalQueueTarget(application.id,request);
 assert.ok(target);
 const scoped={...options,authority:{target,request}};
 const {portalFanoutAuthority,lockFanoutDestination}=await import("../src/lib/portalFanoutScope");
 const authority=await portalFanoutAuthority(application,{request},actors[0].id);
 const [university]=await db.insert(universitiesTable).values({name:"Review "+tag,country:"Test"}).returning();
 const [program]=await db.insert(programsTable).values({universityId:university.id,name:"Review programme"}).returning();
 const [destination]=await db.insert(portalUniversitiesTable).values({universityKey:"review_"+tag,universityName:university.name,adapterKey:"test",crmUniversityId:university.id}).returning();
 const guard={authority,source:application,destination,viaAggregator:false,universityId:university.id,program,mode:"dry" as const};
 await db.transaction(tx=>lockFanoutDestination(tx,guard));
 await assert.rejects(db.transaction(tx=>lockFanoutDestination(tx,{...guard,existingId:otherApp.id})),WriteAuthorityChanged);
 await assert.rejects(db.transaction(tx=>lockFanoutDestination(tx,{...guard,viaAggregator:true})),WriteAuthorityChanged);
 await assert.rejects(db.transaction(tx=>lockFanoutDestination(tx,{...guard,destination:{...destination,verificationGeneration:destination.verificationGeneration+1}})),WriteAuthorityChanged);
 await db.update(usersTable).set({permissionOverrides:{"applications.create":false}}).where(eq(usersTable.id,actors[0].id));
 await assert.rejects(db.transaction(tx=>lockFanoutDestination(tx,guard)),WriteAuthorityChanged);
 await assert.rejects(autoFillMissingBirthCityFromDocuments(options),WriteAuthorityChanged);
 await db.update(usersTable).set({permissionOverrides:actors[0].permissionOverrides}).where(eq(usersTable.id,actors[0].id));
 const {bindPortalExecution,bindDiagnosticDryRun,requirePortalWorkerScope,loadPortalPartnerVerificationBinding,cleanupPortalProfile}=await import("@workspace/portal-runner");
 const worker=await import("../../portal-automation-worker/src/credResolver");
 const {setPortalCredentials}=await import("../src/lib/portalCredentials");
 process.env.ENCRYPTION_KEY=randomUUID();
 process.env.RELEASE_ID="test-"+tag;
 const synthetic={username:randomUUID(),password:randomUUID()};
 await db.transaction(tx=>setPortalCredentials(null,destination.adapterKey,synthetic,tx));
 const binding=await loadPortalPartnerVerificationBinding(destination.id);
 assert.ok(binding);
 assert.ok((await worker.resolveVerifiedPortalCreds(binding)).user===synthetic.username);
 await assert.rejects(worker.resolvePortalCreds(destination.universityKey,"different"),/BINDING_UNAVAILABLE/);
 await assert.rejects(worker.resolveVerifiedPortalCreds({...binding,credentialId:binding.credentialId+5}),/BINDING_UNAVAILABLE/);
 await assert.rejects(worker.resolveVerifiedPortalCreds({...binding,credentialUpdatedAt:new Date(0)}),/BINDING_UNAVAILABLE/);
 const {reconcilePortalUniversityCrmLinks:relink}=await import("../src/lib/portalUniversityLinker");
 const [owner]=await db.insert(usersTable).values({role:"super_admin",isActive:true,emailVerified:true,
    email:`relink-${tag}@example.invalid`,firstName:"TEST",lastName:"OWNER"}).returning();
 const ownerSid=await createSession({user:owner as any,access_token:"TEST ONLY"},owner.id);
 const ownerReq={user:owner,headers:{},cookies:{sid:ownerSid}} as unknown as express.Request;
 const [unlinked]=await db.insert(portalUniversitiesTable).values({universityKey:"link_"+tag,universityName:university.name,adapterKey:"link_"+tag}).returning();
 const mapping=async()=> (await db.select({id:portalUniversitiesTable.crmUniversityId,
   version:portalUniversitiesTable.verificationGeneration}).from(portalUniversitiesTable).where(eq(portalUniversitiesTable.id,unlinked.id)))[0];
 await assert.rejects(relink({request,force:true}),WriteAuthorityChanged);
 await assert.rejects(relink({request:{...ownerReq,cookies:{sid:sessions[0]}} as express.Request}),WriteAuthorityChanged);
 await assert.rejects(relink({request:{...ownerReq,impersonatedSession:true} as express.Request}),WriteAuthorityChanged);
 await db.update(usersTable).set({permissionOverrides:{"settings.edit":false}}).where(eq(usersTable.id,owner.id));
 await assert.rejects(relink({request:ownerReq,force:true}),WriteAuthorityChanged);
 await db.update(usersTable).set({permissionOverrides:owner.permissionOverrides}).where(eq(usersTable.id,owner.id));
 check("denied and revoked link requests cannot change the destination",await mapping(),{id:null,version:unlinked.verificationGeneration});
 const hook="relink_"+tag;
 await pool.query(`CREATE FUNCTION ${hook}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='relink_portal_universities' THEN RAISE EXCEPTION 'TEST_RELINK_AUDIT'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${hook} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${hook}()`);
 try {
   await assert.rejects(relink({request:ownerReq}),(e:any)=>String(e.cause?.message??e.message).includes("TEST_RELINK_AUDIT"));
   check("link and verification generation roll back with a failed audit",await mapping(),{id:null,version:unlinked.verificationGeneration});
 } finally {await pool.query(`DROP TRIGGER ${hook} ON audit_logs; DROP FUNCTION ${hook}()`);}
 await relink({request:ownerReq});
 check("only the linked portal advances its credential generation",await mapping(),{id:university.id,version:unlinked.verificationGeneration+1});
 await relink({request:ownerReq});
 check("a repeat does not invalidate fresh partner verification",await mapping(),{id:university.id,version:unlinked.verificationGeneration+1});
 const links=await db.select().from(auditLogsTable).where(and(eq(auditLogsTable.action,"portal.university_linked"),eq(auditLogsTable.resourceId,unlinked.id)));
 check("per-destination receipt belongs to the acting administrator",links.map(l=>l.userId),[owner.id]);
 const [empty,twinA,twinB]=await db.insert(universitiesTable).values([
    {name:"Empty "+tag,country:"Test"},{name:"Twin "+tag,country:"Test"},{name:"Twin "+tag+" University",country:"Test"}
 ]).returning();
 await db.insert(programsTable).values({universityId:twinA.id,name:"TEST one candidate with programs"});
 const pending=await db.insert(portalUniversitiesTable).values([empty,twinB].map((u,i)=>({
   universityName:u.name,universityKey:"pending"+i+tag,adapterKey:"pending"+i+tag
 }))).returning();
 const skipped=await relink({request:ownerReq});
 check("inactive catalogues and ambiguous identities cannot generate a link",pending.map(p=>skipped.unmatched.find(u=>u.universityKey===p.universityKey)?.reason),["no_match","ambiguous"]);
 for(const p of pending) {
   const [row]=await db.select().from(portalUniversitiesTable).where(eq(portalUniversitiesTable.id,p.id));
   check("no evidence generation on ambiguous or unavailable match "+p.id,[row.crmUniversityId,row.verificationGeneration],[null,p.verificationGeneration]);
 }
 const [workerApp]=await db.insert(applicationsTable).values({studentId:student.id,branchId:branch.id,universityId:university.id,programId:program.id}).returning();
 const [job]=await db.insert(portalSubmissionsTable).values({studentId:student.id,applicationId:workerApp.id,
   universityKey:destination.universityKey,universityName:destination.universityName,adapterKey:destination.adapterKey,
   status:"queued",attempts:0,mode:"dry"}).returning();
 const {claimById}=await import("@workspace/portal-runner");
 const claim=await claimById(job.id,tag);
 assert.ok(claim);
 const rev=await requirePortalWorkerScope(claim,tag,binding);
 await assert.rejects(bindPortalExecution(claim,tag,binding,"real"),/MODE_CHANGED/);
 await assert.rejects(bindPortalExecution(claim,tag,binding),/VERIFICATION_CHANGED|TARGET_CHANGED/);
 await assert.rejects(bindDiagnosticDryRun(workerApp.id,"unmapped-"+tag,binding),/TARGET_CHANGED/);
 await assert.rejects(bindDiagnosticDryRun(workerApp.id,destination.universityKey,binding),/VERIFICATION_CHANGED|TARGET_CHANGED/);
 checks.push("manual and scheduled runs require current partner verification and cannot elevate a dry run");
 await assert.rejects(requirePortalWorkerScope(claim,"another",binding),/TARGET_CHANGED/);
 await assert.rejects(requirePortalWorkerScope({...claim,attempts:1},tag,binding),/TARGET_CHANGED/);
 await assert.rejects(requirePortalWorkerScope({...claim,applicationTarget:null},tag,binding),/TARGET_CHANGED/);
 await assert.rejects(requirePortalWorkerScope({...claim,submissionAction:"withdraw"},tag,binding),/TARGET_CHANGED/);
 await db.update(portalSubmissionsTable).set({organizationId:12}).where(eq(portalSubmissionsTable.id,job.id));
 await assert.rejects(requirePortalWorkerScope(claim,tag,binding),/TARGET_CHANGED/);
 await db.update(portalSubmissionsTable).set({organizationId:null}).where(eq(portalSubmissionsTable.id,job.id));
 await db.update(applicationsTable).set({branchId:otherBranch.id}).where(eq(applicationsTable.id,workerApp.id));
 await assert.rejects(requirePortalWorkerScope(claim,tag,binding),/TARGET_CHANGED/);
 await db.update(applicationsTable).set({branchId:branch.id}).where(eq(applicationsTable.id,workerApp.id));
 await assert.rejects(requirePortalWorkerScope(claim,tag,binding,rev),/TARGET_CHANGED/);
 checks.push("portal credentials and lease require the verified account, live office, exact job, current version and shared scope");
 const {programDocumentRequirementsTable}=await import("@workspace/db");
 const {writebackResult,deferPortalDocuments,requireApprovedPortalDocuments,getApplicationMandatoryDocumentStatus,PortalDocumentsPending}=await import("@workspace/portal-runner");
 const {checkMandatoryDocsForApplication}=await import("../src/lib/mandatoryDocs");
 const [required]=await db.insert(programDocumentRequirementsTable).values({programId:program.id,documentType:"passport",mandatory:true}).returning();
 const sample={studentId:student.id,name:"TEST ONLY",type:"passport",fileData:Buffer.from("TEST").toString("base64"),mimeType:"application/pdf"};
 const packet=await db.insert(documentsTable).values([
   {...sample,applicationId:workerApp.id,status:"pending"},
   {...sample,applicationId:otherApp.id,status:"approved"},
   {...sample,applicationId:workerApp.id,status:"approved",fileData:null},
   {...sample,applicationId:workerApp.id,type:"photo",status:"pending"},
 ]).returning();
 check("another application, pending and empty documents never satisfy an obligation",(await checkMandatoryDocsForApplication(workerApp.id))?.missing,["passport"]);
 await assert.rejects(requireApprovedPortalDocuments(workerApp.id),PortalDocumentsPending);
 check("a different target cannot defer the job",await deferPortalDocuments({...claim,applicationTarget:null},tag),false);
 check("another worker cannot defer the job",await deferPortalDocuments(claim,tag+"x"),false);
 check("an owned job waits in the same queue",await deferPortalDocuments(claim,tag),true);
 check("a deferred job does not spin on every poll",await claimById(job.id,tag),null);
 await db.update(documentsTable).set({status:"approved",updatedAt:sql`clock_timestamp()`}).where(eq(documentsTable.id,packet[0].id));
 const retry=await claimById(job.id,tag);
 check("the same job is eligible when approved",retry?.id,job.id);
 check("the previous claim cannot release a new attempt",await deferPortalDocuments(claim,tag),false);
 assert.ok(retry);
 await assert.rejects(writebackResult(claim,tag,null,"STALE"),/PORTAL_SUBMISSION_LEASE_LOST/);
 await assert.rejects(writebackResult(retry,tag+"-other",null,"FOREIGN"),/PORTAL_SUBMISSION_LEASE_LOST/);
 await assert.rejects(writebackResult({...retry,applicationId:otherApp.id},tag,null,"RETARGET"),/PORTAL_SUBMISSION_LEASE_LOST/);
 await assert.rejects(writebackResult({...retry,mode:"real"},tag,null,"MODE"),/PORTAL_SUBMISSION_LEASE_LOST/);
 await requirePortalWorkerScope(retry,tag,binding);
 await requireApprovedPortalDocuments(workerApp.id);
 check("optional unapproved photos stay out of the packet",(await getApplicationMandatoryDocumentStatus(workerApp.id))?.uploaded,["passport"]);
 await db.update(documentsTable).set({status:"rejected"}).where(eq(documentsTable.id,packet[0].id));
 await assert.rejects(requireApprovedPortalDocuments(workerApp.id),PortalDocumentsPending);
 for(const d of packet)await db.delete(documentsTable).where(eq(documentsTable.id,d.id));
 await db.delete(programDocumentRequirementsTable).where(eq(programDocumentRequirementsTable.id,required.id));
 const {mkdtemp,stat,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 await writebackResult(retry,tag,null,"SYNTHETIC_LOCAL_FAILURE");
 await assert.rejects(writebackResult(retry,tag,null,"REPLAY"),/PORTAL_SUBMISSION_LEASE_LOST/);
 const [winner]=await db.select().from(portalSubmissionsTable).where(eq(portalSubmissionsTable.id,job.id));
 check("only the current attempt writes once",[winner.status,winner.lockedBy,winner.error],["failed",null,"SYNTHETIC_LOCAL_FAILURE"]);
 const scratch=await mkdtemp(join(tmpdir(),"portal-sub-"+job.id+"-"));
 const otherScratch=await mkdtemp(join(tmpdir(),"review-"+tag+"-"));
 const {buildStudentProfile,buildProfileFromApplication,runSubmission}=await import("@workspace/portal-runner");
 const emptyCheck=async()=>{};
 await assert.rejects(buildStudentProfile(job.id,emptyCheck),/PORTAL_EXECUTION_SCOPE_REQUIRED/);
 await assert.rejects(buildProfileFromApplication(workerApp.id,emptyCheck),/PORTAL_EXECUTION_SCOPE_REQUIRED/);
 await assert.rejects(runSubmission(claim,{} as any,{},otherScratch,{user:synthetic.username,password:synthetic.password},
    {adapterKey:destination.adapterKey,revalidateWorker:emptyCheck}),/PORTAL_EXECUTION_SCOPE_REQUIRED/);
 checks.push("unbound profile and runner entry points fail before file access, login or provider use");
 try {
   await cleanupPortalProfile(otherScratch);
   assert.ok((await stat(otherScratch)).isDirectory());
   await cleanupPortalProfile(scratch);
   await assert.rejects(stat(scratch),{code:"ENOENT"});
 } finally { await rm(otherScratch,{recursive:true,force:true});await rm(scratch,{recursive:true,force:true}); }
 checks.push("cleanup removes a worker temp directory and leaves unrelated folders alone");
 await db.update(programsTable).set({isActive:false}).where(eq(programsTable.id,program.id));
 await assert.rejects(db.transaction(tx=>lockFanoutDestination(tx,guard)),WriteAuthorityChanged);
 checks.push("fanout checks current office, app, staff grants, aggregator membership, verification generation and program");
 await db.update(applicationsTable).set({branchId:otherBranch.id}).where(eq(applicationsTable.id,application.id));
 await assert.rejects(verifyStudentIdentityAgainstPassport(scoped),WriteAuthorityChanged);
 await assert.rejects(autoFillMissingBirthCityFromDocuments({...options,authority:{target,request:"automatic"}}),WriteAuthorityChanged);
 await db.update(applicationsTable).set({branchId:branch.id}).where(eq(applicationsTable.id,application.id));
 check("denials do not create reviews",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.studentId,student.id))).length,0);
 const excluded=await db.insert(documentsTable).values([{status:"rejected",applicationId:null},{status:"pending",applicationId:otherApp.id}].map(d=>({...d,studentId:student.id,name:"TEST foreign passport",type:"passport",fileData:"DO NOT LOAD"}))).returning();
 check("eligible cached proof only",(await verifyStudentIdentityAgainstPassport(scoped)).documentId,document.id);
 check("valid birth city review can be requested for the owning application",(await autoFillMissingBirthCityFromDocuments(scoped)).status,"review_required");
 for(const d of excluded){
   check("another application's passport or rejected evidence never triggers review",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.documentId,d.id))).length,0);
   await db.delete(documentsTable).where(eq(documentsTable.id,d.id));
 }
 check("passport mismatch requests review instead of replacing populated identity",(await autoSyncProfileIdentityFromPassport(options)).status,"review_required");
 check("missing fields require student review",(await autoFillMissingProfileFromPassport({...options,requiredFields:["motherName","gender","cityOfBirth"]})).status,"review_required");
 check("invalid dates require review without repair",(await autoRepairInvalidProfileDatesFromPassport({...options,invalidFields:["dateOfBirth"]})).status,"review_required");
 check("even self-proving address city is not silently saved",(await autoFillMissingAddressCity({...options,requiredFields:["addressCity"]})).status,"review_required");
 check("stored high-confidence birth city is not silently saved",(await autoFillMissingBirthCityFromDocuments({...options,requiredFields:["cityOfBirth"]})).status,"review_required");
 check("cached mismatch stays a mismatch",(await verifyStudentIdentityAgainstPassport(options)).status,"mismatch");
 await db.insert(auditLogsTable).values({userId:actors[0].id,resource:"student",resourceId:student.id,action:"portal_preflight_identity_sync_updated",changes:JSON.stringify({fields:["firstName","lastName","passportNumber"]}),createdAt:new Date(Date.now()-20000)});
 await db.insert(auditLogsTable).values({userId:actors[1].id,resource:"student",resourceId:student.id,action:"update_student",changes:JSON.stringify({firstName:"KEEP",lastName:"STUDENT",passportNumber:oldPassport}),createdAt:new Date(Date.now()-15000)});
 check("student audit cannot masquerade as a recorded staff override",(await autoSyncProfileIdentityFromPassport(options)).status,"review_required");
 await db.insert(auditLogsTable).values({userId:actors[0].id,resource:"student",resourceId:student.id,action:"update_student",changes:JSON.stringify({firstName:"KEEP",lastName:"STUDENT",passportNumber:oldPassport}),createdAt:new Date(Date.now()-10000)});
 const locked=await autoSyncProfileIdentityFromPassport(options);check("recorded field-specific human override remains supported",locked.status,"manual_override");check("only the prior authorized corrected fields stay locked",locked.lockedFields.sort(),["firstName","lastName","passportNumber"].sort());
 await Promise.all(Array.from({length:4},()=>autoFillMissingProfileFromPassport({...options,requiredFields:["motherName"]})));
 check("concurrent review requests deduplicate",(await db.select().from(documentProfileReviewsTable).where(and(eq(documentProfileReviewsTable.studentId,student.id),eq(documentProfileReviewsTable.documentId,document.id)))).length,1);
 check("original student including names, dates and grades preserved",await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)),original);
 check("original bytes, metadata and cached extraction preserved",await db.select().from(documentsTable).where(eq(documentsTable.id,document.id)),originalDoc);
 check("no background provider call",externalAttempts,0);
 const sameProof={...proof,firstName:"KEEP",lastName:"STUDENT",passportNumber:oldPassport};
 await db.update(documentsTable).set({extractedData:JSON.stringify(sameProof)}).where(eq(documentsTable.id,document.id));
 const confirmedCache=await db.select().from(documentsTable).where(eq(documentsTable.id,document.id));
 check("existing matching cache remains supported",(await autoSyncProfileIdentityFromPassport(options)).status,"already_matches");
 check("existing cached consistency check remains read-only",(await verifyStudentIdentityAgainstPassport(options)).status,"verified");
 await db.update(studentsTable).set({passportNumber:oldPassport}).where(eq(studentsTable.id,other.id));
 check("duplicate passport conflict still blocks even a matching cache",(await autoSyncProfileIdentityFromPassport(options)).status,"passport_conflict");
 await db.update(studentsTable).set({passportNumber:otherPassport}).where(eq(studentsTable.id,other.id));
 // A newer unprocessed document must not trigger an implicit model call.
 const [fresh]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST latest passport.png",type:"passport",fileData:"UNREADABLE TEST BYTES",status:"pending"}).returning();
 check("new unprocessed passport requires review, never provider-outage bypass",(await autoSyncProfileIdentityFromPassport(options)).status,"review_required");
 check("read-only verification cannot turn missing extraction into verified",(await verifyStudentIdentityAgainstPassport(options)).status,"review_required");
 check("still no provider or byte fetch",externalAttempts,0);
 const [faultDoc]=await db.insert(documentsTable).values({studentId:student.id,name:"TEST fault passport.png",type:"passport",fileData:"NO READ"}).returning();
 const name=`test_portal_review_${tag}`;
 await pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='document_profile_review_requested' AND NEW.resource_id=${student.id} THEN RAISE EXCEPTION 'TEST REVIEW AUDIT FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
 try{await assert.rejects(()=>autoSyncProfileIdentityFromPassport(options));check("review insert rolls back with failed audit",(await db.select().from(documentProfileReviewsTable).where(eq(documentProfileReviewsTable.documentId,faultDoc.id))).length,0);}finally{await pool.query(`DROP TRIGGER ${name} ON audit_logs; DROP FUNCTION ${name}()`);}
 check("failed audit never changes profile",await db.select().from(studentsTable).where(eq(studentsTable.id,student.id)),original);
 const delegated=await createSession({user:actors[1] as any,access_token:"TEST ONLY",originalSid:sessions[0],issued_at:(await getSession(sessions[0]))!.issued_at});
 const app=express();app.use(express.json());app.use((req,_res,next)=>{const actor=Number(req.headers["x-fixture-actor"]??1);req.user=actors[actor] as any;req.cookies={sid:req.headers["x-fixture-delegated"]?delegated:sessions[actor]};next();});app.use("/api",intakeRouter);
 app.use("/api",(await import("../src/routes/documents")).default);
 server=app.listen(0,"127.0.0.1");await once(server,"listening");base=`http://127.0.0.1:${(server.address() as any).port}`;
 async function call(path:string,body:unknown,actor=1,delegatedSession=false){const response=await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json","x-fixture-actor":String(actor),...(delegatedSession?{"x-fixture-delegated":"1"}:{})},body:JSON.stringify(body)});return {status:response.status,body:await response.json() as any};}
 process.env.ASSET_URL_SIGNING_SECRET=randomUUID()+randomUUID();
 const {buildSignedDocumentPath}=await import("@workspace/portal-adapters");
 const [linkedDoc]=await db.insert(documentsTable).values({...sample,status:"approved",applicationId:workerApp.id}).returning();
 const signed=buildSignedDocumentPath(linkedDoc.id);
 assert.ok(signed);
 const response=await fetch(base+signed);
 check("a valid approved document is readable",response.status,200);
 await response.arrayBuffer();
 await db.update(documentsTable).set({status:"pending"}).where(eq(documentsTable.id,linkedDoc.id));
 check("a valid link stops working after approval is revoked",(await fetch(base+signed)).status,404);
 await db.delete(documentsTable).where(eq(documentsTable.id,linkedDoc.id));
 const preview=await call("/api/students/me/document-intake/preview",{documentIds:[document.id],mode:"manual",consent:true});check("student can preview the preserved document manually",preview.status,200);
 check("new city and gender fields are current snapshots",[preview.body.current.addressCity,preview.body.current.cityOfBirth,preview.body.current.gender],[null,null,null]);
 const approval={proposalId:preview.body.proposalId,changes:{addressCity:"GUJRAT",cityOfBirth:"LAHORE",gender:"male"},consent:true};
 check("staff cannot approve the student's identity fields",(await call("/api/students/me/document-intake/approve",approval,0)).status,403);
 check("delegation cannot approve the student's identity fields",(await call("/api/students/me/document-intake/approve",approval,1,true)).status,403);
 check("only explicit direct-student approval applies selected fields",(await call("/api/students/me/document-intake/approve",approval)).status,200);
 const [after]=await db.select().from(studentsTable).where(eq(studentsTable.id,student.id));
 check("selected city and gender facts applied",[after.addressCity,after.cityOfBirth,after.gender],["GUJRAT","LAHORE","male"]);
 const unaffected=({...after,addressCity:null,cityOfBirth:null,gender:null,updatedAt:original[0].updatedAt});
 check("all other profile facts remain original",unaffected,original[0]);
 check("consent approval does not modify the source document",await db.select().from(documentsTable).where(eq(documentsTable.id,document.id)),confirmedCache);
 check("provider remains untouched after manual approval",externalAttempts,0);
}finally{globalThis.fetch=realFetch;console.log(JSON.stringify({passed:checks.length,checks,providerAttempts:externalAttempts}));if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));await feedBus.shutdown();await pool.end();}
