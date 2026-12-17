import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import pg from "pg";

assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
for (const [name, value] of Object.entries({
  STAGING_AUDIT_DISPOSABLE: "1", ALLOW_LIVE_INTEGRATIONS: "false", NODE_ENV: "test",
  EMAIL_DELIVERY_DISABLED: "true", BACKGROUND_JOBS_ENABLED: "false",
})) assert.equal(process.env[name], value);
const { db, pool, agentsTable, agencyAssignedStaffTable, agentApplicationsTable, branchesTable, agentBranchesTable, usersTable, applicationsTable, documentsTable,
  studentsTable, notesTable, commissionsTable, serviceFeesTable, contractTemplatesTable, signingSessionsTable, signedContractsTable } = await import("@workspace/db");
assert.deepEqual((await pool.query("select current_database() db, current_user u, inet_server_port() p")).rows[0],
  { db: "fasos_apply_local", u: "fas_migrator", p: 5433 });
const { createSession, getSession } = await import("../src/lib/replitAuth");
const { default: app } = await import("../src/app");
const { feedBus } = await import("../src/lib/feedBus");

test("staging access boundaries with disposable organisations and sessions", async t => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await feedBus.shutdown();
    await pool.end();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  process.env.ALLOWED_ORIGINS = origin;
  const [local, away] = await db.insert(branchesTable).values([{name:"TEST ACCESS "+randomUUID()}, {name:"TEST AWAY "+randomUUID()}]).returning();
  const person = () => ({ firstName:"Test", lastName:"Intake", email:randomUUID()+"@example.invalid" });
  async function actor(role:string, managingAgentId?:number, switches = ["students","applications","commissions"]) {
    const [u] = await db.insert(usersTable).values({ ...person(), role, isActive:true, emailVerified:true,
      managingAgentId, branchId:local.id, agentStaffPermissions: role === "agent_staff" ? switches : [] }).returning();
    const sid = await createSession({ user: { ...u, replitId: "synthetic-"+u.id, language:"en" }, access_token:"test" }, u.id);
    return { id:u.id, sid, role };
  }
  async function agency(role:string, parentAgentId?:number) {
    const owner=await actor(role);
    const [agency]=await db.insert(agentsTable).values({ ...person(), userId:owner.id, parentAgentId, companyName:"TEST INTAKE" }).returning();
    await db.insert(agentBranchesTable).values({agentId:agency.id,branchId:local.id});
    return { owner, id:agency.id, member:await actor("agent_staff", agency.id) };
  }
  const { getAgentNotificationRecipientIds, getAgentVisibleIds } = await import("../src/lib/agentVisibility");
  async function request(who:{sid:string}, path:string, method="GET", body?:unknown, idempotencyKey?:string) {
    const csrf=randomUUID();
    const res=await fetch(origin+"/api"+path, { method, redirect:"error", headers:{
      ...(idempotencyKey ? {"idempotency-key":idempotencyKey} : {}),
      origin, "content-type":"application/json", "x-csrf-token":csrf, cookie:"sid="+who.sid+"; csrf_token="+csrf,
    }, ...(body ? { body:JSON.stringify(body) } : {}) });
    const data=await res.json().catch(()=>null);
    return {status:res.status, data, cache:res.headers.get("cache-control")};
  }
  const first=await agency("agent"), second=await agency("agent"), child=await agency("sub_agent",first.id);
  const manager=await actor("manager"), staff=await actor("staff");
  const [mine,theirs,sub,foreign,unassigned]=await db.insert(studentsTable).values([
    {...person(),agentId:first.id,branchId:local.id,assignedToId:staff.id},
    {...person(),agentId:second.id,branchId:local.id},
    {...person(),agentId:child.id,branchId:local.id},
    {...person(),agentId:first.id,branchId:away.id},
    {...person(),branchId:local.id},
  ]).returning();
  await t.test("staff cards keep other branches, non-staff, account secrets and revoked writes out",async()=>{
    const lead=await actor("admin"), worker=await actor("staff"), remote=await actor("staff");
    await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,remote.id));
    const path="/staff-cards/"+worker.id;
    const view=await request(lead,path);
    assert.equal(view.status,200);
    assert.equal(view.data.user.id,worker.id);
    for (const key of ["passwordHash","permissionOverrides","totpSecret","passwordResetToken"]) assert.equal(key in view.data.user,false);
    for (const id of [remote.id,first.owner.id]) {
      assert.equal((await request(lead,"/staff-cards/"+id)).status,404);
      assert.equal((await request(lead,"/staff-cards/"+id+"/countries")).status,404);
      assert.equal((await request(lead,"/staff-cards/"+id+"/profile","PUT",{firstName:"No"})).status,403);
    }
    assert.equal((await request(lead,path+"/profile","PUT",{firstName:"Allowed"})).status,200);
    assert.equal((await request(lead,path+"/assigned-students","POST",{studentId:foreign.id})).status,404);
    await db.update(usersTable).set({permissionOverrides:{"users.edit":false}}).where(eq(usersTable.id,lead.id));
    assert.equal((await request(lead,path+"/profile","PUT",{firstName:"No"})).status,403);
    assert.equal((await db.select().from(usersTable).where(eq(usersTable.id,worker.id)))[0].firstName,"Allowed");
  });
  await t.test("person history checks current branch, assignment and agent for notes and follow-ups",async()=>{
    const own = await actor("staff");
    const [record] = await db.insert(studentsTable).values({...person(),branchId:local.id,assignedToId:own.id}).returning();
    const history=(id:number)=>"/persons/feed?context=student&id="+id;
    assert.equal((await request(own,history(record.id))).status,200);
    assert.equal((await request(own,history(foreign.id))).status,403);
    assert.equal((await request(first.owner,history(theirs.id))).status,403);
    await db.update(studentsTable).set({branchId:away.id}).where(eq(studentsTable.id,record.id));
    assert.equal((await request(own,history(record.id))).status,403);
  });
  await t.test("branch admins cannot invoke global checks and can still read their local reports",async()=>{
    const viewer=await actor("admin");
    for (const path of ["/admin/data-quality/duplicates","/admin/data-quality/application-lead-links",
      "/pipeline-stages/lead/delivery-history","/ai-personas/queue/actions"]) {
      assert.equal((await request(viewer,path)).status,403,path);
    }
    for (const path of ["/quality/staff-summary","/quality/topics","/quality/team-trend","/quality/conversations","/stats/kommo-summary"]) {
      assert.equal((await request(viewer,path)).status,200,path);
    }
  });
  await t.test("invalid links, forged events and inactive wishlist targets are rejected",async()=>{
    const {isFeedEvent}=await import("../src/lib/feedBus");
    const {isDisplayUrl}=await import("../src/lib/displayUrl");
    const event={personKeys:["student_2"],itemId:1,action:"note_added"};
    assert.equal(isFeedEvent(event),true);
    for(const extra of [{itemId:0},{action:"other"},{personKeys:["student_0"]},{personKeys:["student_1","student_2"]},{detail:"test"}]) {
      assert.equal(isFeedEvent({...event,...extra}),false);
    }
    for(const url of ["javascript:void(0)","//example.invalid","/\\example.invalid","https://name@example.invalid"]) assert.equal(isDisplayUrl(url),false);
    for(const url of ["/assets/icon.png","https://example.invalid/a"]) assert.equal(isDisplayUrl(url),true);
    const viewer=await actor("admin");
    assert.equal((await request(viewer,"/wishlists","POST",{programId:2147483647})).status,404);
    assert.equal((await request(viewer,"/wishlists/12oops","DELETE")).status,400);
  });

  await t.test("board scope precedes role, creator, membership and pagination",async()=>{
    const {canUseWorkBoard, workBoardBranch} = await import("../src/lib/workPipelines");
    const board = {branchId:local.id, createdBy:staff.id, memberIds:[staff.id]} as any;
    const user = {id:staff.id,role:"staff",branchId:local.id};
    assert.equal(canUseWorkBoard(user,board),true);
    assert.equal(canUseWorkBoard({...user,id:manager.id},board),false);
    assert.equal(canUseWorkBoard({...user,branchId:away.id},board),false);
    assert.equal(canUseWorkBoard({...user,role:"admin",branchId:away.id},board),false);
    assert.equal(canUseWorkBoard({...user,role:"admin"},board),true);
    assert.equal(canUseWorkBoard({...user,role:"agent"},board),false);
    assert.equal(canUseWorkBoard({...user,branchId:null},{...board,branchId:undefined}),false);
    assert.equal(canUseWorkBoard({...user,role:"super_admin",branchId:away.id},board),true);
    const c = await pool.connect();
    try {
      assert.equal(await workBoardBranch(c,user),local.id);
      await assert.rejects(workBoardBranch(c,{...user,role:"admin"},away.id));
      await assert.rejects(workBoardBranch(c,{...user,role:"super_admin"},away.id,board));
      await assert.rejects(workBoardBranch(c,{...user,role:"super_admin"},2147483647));
    } finally {c.release();}
  });
  await t.test("shared contact details cannot reparent documents or satisfy the preflight",async()=>{
    const {leadsTable}=await import("@workspace/db");
    const {studentIntakeTypes,adoptConvertedLeadDocuments}=await import("../src/lib/leadDocAdoption");
    const [lead]=await db.insert(leadsTable).values({...person(),email:mine.email,branchId:local.id,agentId:first.id}).returning();
    const add = (source:string,status:string)=>db.insert(documentsTable).values({
      name:"test",leadId:lead.id,type:"passport",source,status
    }).returning();
    const [chat]=await add("inbox","pending");
    const [auto]=await add("inbox_ai","approved");
    const [selected]=await add("inbox","approved");
    assert.deepEqual(await studentIntakeTypes(mine.id),[]);
    for (const other of [theirs,foreign,sub])
      await assert.rejects(db.transaction(tx=>adoptConvertedLeadDocuments(tx,lead.id,other.id)),/scope changed/);
    await db.transaction(tx=>adoptConvertedLeadDocuments(tx,lead.id,mine.id));
    assert.deepEqual(await studentIntakeTypes(mine.id),["passport"]);
    const owner=async(id:number)=>(await db.select().from(documentsTable).where(eq(documentsTable.id,id)))[0].studentId;
    assert.equal(await owner(chat.id),null);
    assert.equal(await owner(auto.id),null);
    assert.equal(await owner(selected.id),mine.id);
    await db.delete(documentsTable).where(eq(documentsTable.leadId,lead.id));
    await db.delete(leadsTable).where(eq(leadsTable.id,lead.id));
  });
  await t.test("a production build on staging does not enable an external provider by default", async () => {
    const { isLiveIntegrationsEnabled } = await import("../src/lib/inbox/liveMode");
    const production = { NODE_ENV: "production" as const };
    for (const marker of [{RELEASE_ID:"staging-guard"}, {BASE_URL:"https://staging.findandstudy.com"},
      {APP_BASE_URL:"https://staging.findandstudy.com"}, {DATABASE_URL:"postgres://db/fasos_staging"},
      {DATABASE_URL:"invalid"}, {ALLOW_LIVE_INTEGRATIONS:"TRUE"}]) {
      assert.equal(isLiveIntegrationsEnabled({ ...production, ...marker }), false);
    }
    assert.equal(isLiveIntegrationsEnabled(production), true);
    assert.equal(isLiveIntegrationsEnabled({ ...production, ALLOW_LIVE_INTEGRATIONS:"false" }), false);
  });

  await t.test("approved actions require a known grant, agency switch and matching purpose", async () => {
    const { permitsApprovedAction: permits } = await import("../src/lib/crmCeiling");
    const grants = new Set(["students.view", "course_finder.access", "not.a.capability"]);
    const switches = new Set(["students"]);
    const member = { role: "agent_staff", grants, switches };
    assert.equal(permits(member, ["students.view"]), true);
    assert.equal(permits(member, ["students.edit"]), false);
    assert.equal(permits(member, ["agency.commissions"]), false);
    assert.equal(permits(member, ["not.a.capability"]), false);
    assert.equal(permits(member, []), false);
    switches.delete("students");
    assert.equal(permits(member, ["students.view"]), false);
    assert.equal(permits(member, ["optional.catalog"]), false);
    switches.add("course_finder");
    assert.equal(permits(member, ["optional.catalog"]), true);
    switches.add("commissions");
    assert.equal(permits(member, ["agency.commissions"]), true);
    assert.equal(permits({ ...member, role: "staff" }, ["agency.commissions"]), false);
    assert.equal(permits({ ...member, role: "super_admin" }, ["documents.download"]), false);
    assert.equal(permits({ ...member, role: "super_admin" }, ["optional.editorial"]), false);
    grants.delete("course_finder.access");
    assert.equal(permits(member, ["optional.catalog"]), false);
  });

  await t.test("an active role and a copied permission array do not prove a signed package",async()=>{
    const {crmActionAllowed}=await import("../src/lib/crmCeiling");
    const actor={id:manager.id,role:"super_admin",branchId:local.id,effectivePermissions:["settings.edit"]};
    for (const key of ["settings.edit","session.self","inbox.member","agency.commissions","optional.catalog"])
      assert.equal(crmActionAllowed(actor,[key]),false);
  });
  const path=(id:number)=>"/students/"+id;
  const notePath=(id:number)=>path(id)+"/notes";
  const [note]=await db.insert(notesTable).values({
    resourceId:foreign.id,resourceType:"student",content:"branch-only",authorId:manager.id,isInternal:true
  }).returning();
  await t.test("signed inbound batches prove every receiving account before any registration or CRM write",async()=>{
    const {createHmac}=await import("node:crypto");
    const {channelAccountsTable:accounts,integrationsTable:integrations}=await import("@workspace/db");
    const key=randomUUID(),foreignKey=randomUUID(),verifyToken=randomUUID();
    const a=randomUUID(),b=randomUUID(),c=randomUUID(),legacy=randomUUID();
    const add=async(channel:string,externalAccountId:string,secret:string,isActive=true)=>{
      const [row]=await db.insert(accounts).values({provider:"direct",channel,externalAccountId,isActive,displayName:"TEST webhook",
        configEncrypted:JSON.stringify({appSecret:secret,webhookVerifyToken:verifyToken})}).returning();
      return row.id;
    };
    const fixture=async(name:string,config:Record<string,string>)=>{
      await db.insert(integrations).values({key:name,name:"TEST webhook",isEnabled:true,category:"test",config})
        .onConflictDoUpdate({target:integrations.key,set:{config,isEnabled:true}});
    };
    await fixture("whatsapp",{phoneNumberId:legacy,appSecret:key});
    const aid=await add("whatsapp",a,key), bid=await add("whatsapp",b,key);
    await add("whatsapp",c,foreignKey);
    const endpoint=origin+"/api/webhooks/";
    const post=async(route:string,data:unknown,secret:string,extra:Record<string,string>={})=>{
      const body=JSON.stringify(data);
      const sig=createHmac("sha256",secret).update(body).digest("hex");
      const response=await fetch(endpoint+route,{method:"POST",redirect:"manual",body,headers:{
        "content-type":"application/json","x-hub-signature-256":"sha256="+sig,"x-late-signature":sig,...extra}});
      return {status:response.status,data:await response.json().catch(()=>null)};
    };
    const batch=(...ids:(string|undefined)[])=>({entry:ids.map(id=>({changes:[{value:{
      metadata:{phone_number_id:id},messages:[{id:randomUUID(),from:"12025550198",type:"text",text:{body:"TEST"}}]}}]}))});
    const messageAccounts=async(ids:string[])=> (await pool.query(
      "SELECT m.external_message_id,c.channel_account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.external_message_id=ANY($1::text[])",
      [ids])).rows;
    const ids=(payload:ReturnType<typeof batch>)=>payload.entry.map(e=>e.changes[0].value.messages[0].id);
    for(const invalid of [batch(a,c),batch(legacy,c),batch(a,undefined),batch(randomUUID()),batch(c)]) {
      assert.equal((await post("whatsapp",invalid,key)).status,401);
      assert.equal((await messageAccounts(ids(invalid))).length,0);
    }
    assert.equal((await db.select().from(accounts).where(eq(accounts.externalAccountId,legacy))).length,0);
    const valid=batch(a,b);
    assert.equal((await post("whatsapp",valid,key)).data?.processed,2);
    assert.equal((await post("whatsapp",valid,key)).data?.processed,2);
    const rows=await messageAccounts(ids(valid));
    assert.equal(rows.length,2);
    assert.deepEqual(ids(valid).map(id=>rows.find(r=>r.external_message_id===id)?.channel_account_id),[aid,bid]);
    assert.equal((await post("whatsapp",batch(legacy),key)).data?.processed,1);
    await add("whatsapp",a,key,false);
    assert.equal((await post("whatsapp",batch(a),key)).status,401);
    await db.update(accounts).set({isActive:false}).where(eq(accounts.id,bid));
    assert.equal((await post("whatsapp",batch(b),key)).status,401);
    const page=randomUUID(),pageId=await add("messenger",page,key);
    const messaging=(account:string,recipient:string)=>({object:"page",entry:[{id:account,messaging:[{
      sender:{id:randomUUID()},recipient:{id:recipient},message:{mid:randomUUID(),text:"TEST"}
    }]}]});
    assert.equal((await post("meta",messaging(page,c),key)).status,401);
    const dm=messaging(page,page);
    assert.equal((await post("meta",dm,foreignKey)).status,401);
    assert.equal((await post("meta",dm,key)).data?.processed,1);
    assert.equal((await messageAccounts([dm.entry[0].messaging[0].message.mid]))[0].channel_account_id,pageId);
    for(const route of ["whatsapp","meta"]) {
      const challenge=await fetch(endpoint+route+"?hub.mode=subscribe&hub.challenge=test&hub.verify_token="+verifyToken);
      assert.equal(challenge.status,200);
      assert.match(challenge.headers.get("content-type")??"",/^text\/plain/);
      assert.equal(await challenge.text(),"test");
    }
    await fixture("zernio",{webhookSecret:key});
    const zid=randomUUID(),event={event:"message.received",account:{id:zid,platform:"whatsapp"},
      message:{id:randomUUID(),platform:"whatsapp",direction:"incoming",conversationId:randomUUID(),
        sender:{id:"12025550197",phoneNumber:"+12025550197"},text:"TEST"}};
    assert.equal((await post("zernio",event,foreignKey)).status,401);
    assert.ok((await post("zernio",{...event,message:{...event.message,platform:"instagram"}},key)).data.skipped);
    assert.ok((await post("zernio",{...event,message:{...event.message,conversationId:""}},key)).data.skipped);
    assert.equal((await db.select().from(accounts).where(eq(accounts.externalAccountId,zid))).length,0);
    assert.equal((await post("zernio",event,key)).status,200);
    assert.equal((await messageAccounts([event.message.id])).length,1);
    const formId=randomUUID();
    await fixture("web_form",{formId,secret:key});
    const headers={"x-webform-token":key,"x-webform-timestamp":String(Math.floor(Date.now()/1000)),"x-webform-request-id":randomUUID()};
    const form={form_id:formId,message:"TEST",submission_id:randomUUID()};
    assert.equal((await post("web-form/other",form,key,headers)).status,404);
    assert.equal((await post("web-form",form,key)).status,401);
    assert.equal((await post("web-form",form,key,headers)).status,200);
    assert.equal((await post("web-form/"+formId,form,key,headers)).data.replayed,true);
    assert.equal((await post("web-form",{...form,message:"changed"},key,headers)).status,409);
  });

  await t.test("legacy diagnostic events project IDs and decisions without contact data or arbitrary payloads",async()=>{
    const { logAudit }=await import("../src/lib/auth");
    const { writeAudit }=await import("../src/lib/auditLog");
    const { latestWhatsAppBlockConfirmation }=await import("../src/lib/inbox/providerBlock");
    const mark=randomUUID()+"@example.invalid";
    let called=false;
    const event={channelAccountId:321,externalContactId:876,confirmed:true,blocked:false,reason:"PROVIDER_CONFIRMED"};
    await logAudit(staff.id,"provider_block_result","conversation",111,
      {...event,recipientName:mark,email:mark,requestKey:mark,token:mark,raw:{body:mark},
        get mode(){called=true;return mark;},toJSON(){called=true;return mark;}},"127.0.0.1");
    await writeAudit({userId:staff.id,action:"agent_profile_field_changed",resource:"agent_profile",resourceId:111,
      changes:{branchId:local.id,phone:{from:mark,to:mark},unknown:mark},ipAddress:mark});
    await logAudit(staff.id,"portal_application_preflight","application",111,{ready:false,
      missingDocuments:["passport"],incompatibleFields:[{field:"passportNumber",detail:mark}],enrichmentWarnings:[mark]});
    const rows=(await pool.query("select changes, ip_address, created_at from audit_logs where user_id=$1 and resource_id=111 order by id",[staff.id])).rows;
    assert.equal(called,false);
    assert.equal(rows.length,3);
    assert.ok(!JSON.stringify(rows).includes(mark));
    assert.equal(rows[0].ip_address,"127.0.0.1");
    assert.equal(rows[1].ip_address,null);
    assert.deepEqual(JSON.parse(rows[0].changes),event);
    assert.equal(latestWhatsAppBlockConfirmation([{changes:rows[0].changes,createdAt:rows[0].created_at}],321,876)?.blocked,false);
    assert.deepEqual(JSON.parse(rows[1].changes),{branchId:local.id,phoneChanged:true});
    assert.deepEqual(JSON.parse(rows[2].changes),{ready:false,missingDocuments:["passport"],incompatibleFields:[{field:"passportNumber"}]});
  });
  await t.test("Meta Ads test requires a configured integration and simulates only for an authorized actor", async () => {
    const { integrationsTable } = await import("@workspace/db");
    const admin = await actor("super_admin");
    const path = "/integrations/meta_ads/test";
    assert.equal((await request(admin, path, "POST", {})).status, 404);
    await db.insert(integrationsTable).values({
      key: "meta_ads", name: "Synthetic ads", category: "test", config: {}, isEnabled: true,
    });
    const result = await request(admin, path, "POST", {});
    assert.equal(result.status, 200);
    assert.equal(result.data.status, "simulated");
    assert.equal(result.data.simulated, true);
    assert.equal(result.data.success, false);
    assert.equal(result.data.verified, false);
    assert.equal((await request(first.owner, path, "POST", {})).status, 403);
  });


  await t.test("social requests bind each permission to the current direct actor and roll back a late denial", async (t) => {
    const { withSocialRequest, requireSocialMaker } = await import("../src/lib/socialOperationsStore");
    const env=process.env;
    const config={SOCIAL_OPERATIONS_TENANT_ID:"0199a200-0000-7000-8000-000000000091",
      SOCIAL_OPERATIONS_ORGANIZATION_ID:"0199a200-0000-7000-8000-000000000092",SOCIAL_OPERATIONS_V1_MODE:"manage"};
    const saved=Object.keys(config).map(key=>[key,env[key]] as const);
    const root=await actor("super_admin");
    const [user]=await db.select().from(usersTable).where(eq(usersTable.id,root.id));
    const req={user,cookies:{sid:root.sid},headers:{}} as any;
    const tid=config.SOCIAL_OPERATIONS_TENANT_ID, oid=config.SOCIAL_OPERATIONS_ORGANIZATION_ID;
    // Seed only the synthetic parent rows on the opt-in, isolated PG gate.
    // Exercise all API and receipt operations with their ordinary connection.
    const fixtureUrl=process.env.PG_GATE_ADMIN_URL;
    assert.equal(fixtureUrl, "postgresql://postgres@127.0.0.1:5433/fasos_apply_local");
    const fixture=new pg.Client({connectionString:fixtureUrl});
    await fixture.connect();
    try {
      assert.deepEqual((await fixture.query("select current_database() db, current_user u, inet_server_port() p")).rows[0],
        { db:"fasos_apply_local", u:"postgres", p:5433 });
      await fixture.query("BEGIN");
      await fixture.query("INSERT INTO tenants(id,slug,legal_name,display_name,status,home_region) VALUES ($1,'test-social-access','Test','Test','ACTIVE','eu-test')",[tid]);
      await fixture.query("INSERT INTO organizations(id,tenant_id,legal_name,display_name,organization_type,status) VALUES ($1,$2,'Test','Test','OPERATING_ENTITY','ACTIVE')",[oid,tid]);
      await fixture.query("COMMIT");
    } finally {
      await fixture.end();
    }
    Object.assign(env,config);
    try {
      // Force a real serialization conflict between the actor snapshot and
      // the first lock. The second attempt must acquire a fresh context.
      const { withSocialOperationsContext }=await import("../src/lib/socialOperationsStore");
      const { lockInteractiveActor }=await import("../src/lib/writeAuthority");
      let attempts=0;
      await withSocialOperationsContext(root.id,"read",async c=>{
        if (++attempts===1) await pool.query("UPDATE users SET is_active = is_active WHERE id=$1",[root.id]);
        assert.equal((await lockInteractiveActor(c,req)).actor.id,root.id);
      });
      assert.equal(attempts,2);
      await t.test("only the intended account can be verified through an enabled, scoped integration", async () => {
        const savedEnv = process.env, originalFetch = globalThis.fetch;
        const fixtureHost = "publisher.example.test";
        let calls = 0, returnedId = "fixture-42", mode = "success";
        const key = "fixture_bridge_" + randomUUID();
        const enabled = (value: boolean) => pool.query("UPDATE integrations SET is_enabled=$2 WHERE key=$1",[key,value]);
        await pool.query("INSERT INTO integrations(key,name,category,is_enabled,config) VALUES($1,'Test bridge','social',true,'{}')",[key]);
        try {
          const create = (integrationKey:string,provider="meta") => request(root,"/social/accounts","POST",{
            provider,accountKind:"PAGE",accountKey:"page:"+randomUUID(),displayName:"Test page",
            requestKey:randomUUID(),integrationKey,externalAccountRef:"fixture-42",
          });
          const draft={provider:"meta",accountKind:"PAGE",accountKey:"page:"+randomUUID(),displayName:"Offline account",externalAccountRef:"fixture-00"};
          const add=await request(root,"/social/accounts","POST",{...draft,requestKey:randomUUID()});
          assert.equal(add.data.status,"DISCONNECTED");
          const link=(extra:Record<string,string>={})=>request(root,"/social/accounts","POST",{
            ...draft,linkDisconnectedId:add.data.id,integrationKey:key,requestKey:randomUUID(),...extra
          });
          assert.equal((await link({externalAccountRef:"wrong"})).status,409);
          assert.equal((await link({provider:"linkedin"})).status,409);
          assert.equal((await link({integrationKey:"instagram",provider:"youtube"})).status,409);
          const linked=await link();
          assert.equal(linked.status,200);
          assert.equal(linked.data.id,add.data.id);
          assert.equal(linked.data.status,"CONNECTED_UNVERIFIED");
          assert.equal((await link()).status,409);
          const page = await create(key);
          assert.equal(page.status,201);
          assert.equal(page.data.status,"CONNECTED_UNVERIFIED");
          const verify = (requestKey=randomUUID()) => request(root,"/social/accounts/"+page.data.id+"/verify","POST",{requestKey});
          const list = async () => (await request(root,"/social/accounts")).data.data.find((r:any)=>r.id===page.data.id);
          assert.equal((await list()).integration_ready,true);
          assert.equal((await verify()).status,503);
          await enabled(false);
          assert.equal((await list()).integration_ready,false);
          assert.equal((await verify()).status,409);
          await enabled(true);
          const localOrigin = origin;
          globalThis.fetch = async (input,init) => {
            const url = new URL(String(input));
            if(url.origin===localOrigin) return originalFetch(input,init);
            assert.equal(url.href,"https://"+fixtureHost+"/v1/accounts/verify");
            assert.equal(JSON.parse(String(init?.body)).integrationKey,key);
            calls++;
            if(mode==="disable") await enabled(false);
            if(mode==="timeout") throw new Error("synthetic offline failure");
            return Response.json({receiptId:"fixture-receipt-"+calls,externalAccountId:returnedId});
          };
          process.env={...savedEnv, SOCIAL_PROVIDER_CONNECTIVITY_ENABLED:"true", ALLOW_LIVE_INTEGRATIONS:"true",
            SOCIAL_PROVIDER_PUBLISHING_ENABLED:"false", SOCIAL_PROVIDER_ADVERTISING_ENABLED:"false",
            SOCIAL_PUBLISHER_BASE_URL:"https://"+fixtureHost+"/", SOCIAL_PUBLISHER_ALLOWED_HOST:fixtureHost,
            SOCIAL_PUBLISHER_TOKEN:"synthetic-only",SOCIAL_PUBLICATION_PROVIDER_ALLOWLIST:"linkedin"};
          assert.equal((await verify()).status,403);
          process.env.SOCIAL_PUBLICATION_PROVIDER_ALLOWLIST="meta";
          assert.equal(calls,0);
          mode="disable";
          assert.equal((await verify()).status,409);
          assert.equal((await list()).status,"CONNECTED_UNVERIFIED");
          await enabled(true);
          mode="success";
          const once=randomUUID();
          const ok=await verify(once);
          assert.equal(ok.data.outcome,"VERIFIED");
          assert.equal((await verify(once)).data.replay,true);
          assert.equal(calls,2);
          mode="timeout";
          const transient=await verify();
          assert.equal(transient.data.outcome,"RETRYABLE_FAILURE");
          assert.equal(transient.data.status,"VERIFIED");
          mode="success";
          returnedId="fixture-other";
          const wrong=await verify();
          assert.equal(wrong.data.outcome,"REAUTH_REQUIRED");
          assert.equal(wrong.data.errorCode,"SOCIAL_ACCOUNT_REFERENCE_MISMATCH");
          assert.equal((await list()).status,"REAUTH_REQUIRED");
          assert.equal(calls,4);
        } finally {
          globalThis.fetch=originalFetch;
          process.env=savedEnv;
        }
      });
      assert.equal((await request(root,"/social/accounts")).status,200);
      assert.equal((await request(root,"/social/ad-campaigns")).status,200);
      const originator=await actor("super_admin");
      const content={requestKey:randomUUID(),title:"TEST",objective:"local approval",audience:"synthetic",
        contentKind:"POST",locales:["en"],channels:["linkedin"],caption:"Test only"};
      const draft=await request(originator,"/social/briefs","POST",content);
      assert.equal(draft.status,201,draft.data?.code);
      const path="/social/briefs/"+draft.data.id;
      // Retain a real earlier version so a stale submit or approval cannot pass as current.
      const originalVersion = String(draft.data.version);
      const revised = await request(originator, path+"/revise", "POST", {
        requestKey: randomUUID(), expectedVersion: originalVersion, caption: "Revised test copy",
      });
      assert.equal(revised.status, 200);
      const currentVersion = String(revised.data.version);
      assert.notEqual(currentVersion, originalVersion);
      const submit = (expectedVersion?: string) => request(originator, path+"/submit", "POST", {
        requestKey: randomUUID(), expectedVersion,
      });
      const missing = await submit();
      assert.equal(missing.status, 400);
      assert.equal(missing.data.error, "SOCIAL_BRIEF_SUBMIT_INVALID");
      const stale = await submit(originalVersion);
      assert.equal(stale.status, 409);
      assert.equal(stale.data.code, "SOCIAL_REVISION_CONFLICT");
      const submitted = await submit(currentVersion);
      assert.equal(submitted.status, 200);
      assert.equal(submitted.data.status, "IN_REVIEW");

      const approval = { decision: "APPROVE", requestKey: randomUUID() };
      const unversioned = await request(root, path+"/review", "POST", approval);
      assert.equal(unversioned.status, 400);
      assert.equal(unversioned.data.error, "SOCIAL_REVIEW_INVALID");
      const outdated = await request(root, path+"/review", "POST", {
        ...approval, requestKey: randomUUID(), expectedVersion: originalVersion,
      });
      assert.equal(outdated.status, 409);
      assert.equal(outdated.data.code, "SOCIAL_REVISION_CONFLICT");
      const accept = { ...approval, requestKey: randomUUID(), expectedVersion: String(submitted.data.version) };
      assert.equal((await request(originator,path+"/review","POST",accept)).status,409);
      await db.update(usersTable).set({permissionOverrides:{"social.manage":false}}).where(eq(usersTable.id,originator.id));
      assert.equal((await request(root,path+"/review","POST",accept)).status,403);
      await db.update(usersTable).set({permissionOverrides:{},isActive:false}).where(eq(usersTable.id,originator.id));
      assert.equal((await request(root,path+"/review","POST",accept)).status,403);
      await db.update(usersTable).set({isActive:true}).where(eq(usersTable.id,originator.id));
      assert.equal((await request(root,path+"/review","POST",accept)).status,200);
      assert.equal((await request(root,path+"/review","POST",accept)).data.replay,true);
      await assert.rejects(withSocialRequest(req,"social.approve",(c,ctx)=>requireSocialMaker(c,ctx,first.owner.id)),/ACCESS_DENIED/);
      const reviewPath="/social/ad-operations/"+randomUUID()+"/review";
      const review={decision:"APPROVE",requestKey:randomUUID()};
      assert.equal((await request(root,reviewPath,"POST",review)).status,404);
      for (const permission of ["social.manage","social.view","social.approve"] as const)
        assert.equal(await withSocialRequest(req, permission, async (_c,ctx)=>ctx.organizationId),oid);
      const never=async()=>{throw Error("must not execute");};
      await assert.rejects(withSocialRequest({...req,impersonatedSession:true},"social.view",never),/ACCESS_DENIED/);
      await assert.rejects(withSocialRequest({...req,cookies:{sid:staff.sid}},"social.manage",never),/ACCESS_DENIED/);
      await assert.rejects(withSocialRequest(req,"social.manage",async(c)=>{
        await c.query("UPDATE users SET permission_overrides=$2 WHERE id=$1",[root.id,{"social.manage":false}]);
      }),/ACCESS_DENIED/);
      assert.equal(await withSocialRequest(req,"social.manage",async()=>true),true);
      await db.update(usersTable).set({permissionOverrides:{"social.approve":false}}).where(eq(usersTable.id,root.id));
      assert.equal((await request(root,reviewPath,"POST",review)).status,403);
      assert.equal((await request(root,"/social/ad-campaigns")).status,200);
      await assert.rejects(withSocialRequest(req,"social.approve",never),/ACCESS_DENIED/);
      assert.equal(await withSocialRequest(req,"social.view",async()=>true),true);
      env.SOCIAL_OPERATIONS_V1_MODE="read";
      await assert.rejects(withSocialRequest(req,"social.manage",never),/READ_ONLY/);
      env.SOCIAL_OPERATIONS_ORGANIZATION_ID=tid;
      await assert.rejects(withSocialRequest(req,"social.view",never),/SCOPE_UNAVAILABLE/);
    } finally {
      for(const [key,value] of saved) if(value===undefined) delete env[key]; else env[key]=value;
    }
  });

  await t.test("category and deadline changes require live authority through the final receipt", async () => {
    const editor = await actor("admin");
    const base = "/website/blog-categories";
    const draft = { name: "Review", slug: "test-" + randomUUID() };
    const globalPath = "/application-deadline-reminders/settings";
    const school = (await pool.query("INSERT INTO universities (name, country) VALUES ('TEST reminder', 'TEST') RETURNING id")).rows[0].id;
    const scope = "/universities/" + school + "/deadline-reminder-settings";
    const policy = await request(editor, scope);
    assert.equal(policy.status, 200);
    assert.equal((await request(staff, scope)).status, 403);
    assert.equal((await request(manager, base, "POST", draft)).status, 403);
    const change = { version:policy.data.version, mode:"CUSTOM", days:[71], actorId:staff.id };
    const globalBefore = await request(editor, globalPath);
    assert.equal(globalBefore.status, 200);
    const name = "test_revoke_editor_" + editor.id;
    await pool.query("CREATE FUNCTION " + name + "() RETURNS trigger LANGUAGE plpgsql AS $editor$ BEGIN " +
      "UPDATE users SET is_active=false WHERE id=NEW.user_id; RETURN NEW; END $editor$");
    try {
      await pool.query("CREATE TRIGGER " + name + " BEFORE INSERT ON audit_logs FOR EACH ROW WHEN " +
        "(NEW.user_id=" + editor.id + " AND NEW.action IN ('cms.blog_category.create','update_deadline_reminder_policy')) EXECUTE FUNCTION " + name + "()");
      assert.equal((await request(editor, base, "POST", draft)).status, 403);
      assert.equal((await request(editor, scope, "PUT", change)).status, 403);
      assert.equal((await pool.query("SELECT 1 FROM website_blog_categories WHERE slug=$1",[draft.slug])).rowCount,0);
      assert.deepEqual((await request(editor, scope)).data, policy.data);
      assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE user_id=$1 AND action IN ('cms.blog_category.create','update_deadline_reminder_policy')",[editor.id])).rowCount,0);
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS " + name + " ON audit_logs");
      await pool.query("DROP FUNCTION " + name + "()");
    }
    const saved = await request(editor, base, "POST", draft);
    assert.equal(saved.status,201);
    const url=base+"/"+saved.data.id;
    assert.equal((await request(editor, url, "POST", draft)).status,405);
    assert.equal((await request(editor, base, "PUT", draft)).status,405);
    assert.equal((await request(editor, url, "PUT", {...draft, name:"Updated"})).status,200);
    assert.equal((await request(editor, url, "DELETE")).status,200);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE user_id=$1 AND resource='website_blog_categories' AND resource_id=$2",[editor.id,saved.data.id])).rowCount,3);
    assert.equal((await request(editor, scope, "PUT", change)).status,200);
    assert.equal((await request(editor, scope, "PUT", change)).status,409);
    assert.equal((await pool.query("SELECT updated_by_id FROM application_deadline_reminder_policies WHERE university_id=$1",[school])).rows[0].updated_by_id,editor.id);
    await db.update(usersTable).set({ permissionOverrides: { "catalog.edit": false, "settings.edit": false } }).where(eq(usersTable.id, editor.id));
    const view = await request(editor, scope);
    assert.equal(view.status,200);
    assert.equal((await request(editor, scope, "PUT", { ...change, version:view.data.version, days:[15] })).status,403);
    assert.equal((await request(editor, globalPath, "PUT", { ...change, mode:"SYSTEM", version:globalBefore.data.version })).status,403);
    assert.deepEqual((await request(editor, globalPath)).data,globalBefore.data);
  });

  await t.test("legacy programme translation cannot call a provider or publish, direct scoped manual editing still works", async () => {
    const {programTranslationWorkerEnabled, startProgramTranslationWorker} = await import("../src/lib/programTranslationWorker");
    const {claimProgramTranslation, completeProgramTranslation, failProgramTranslation} = await import("../src/lib/programTranslationQueue");
    const {translateProgramContent} = await import("../src/lib/programTranslationProvider");
    const {normalizeProgramSourceContent, PROGRAM_AUTOMATION_HOLD} = await import("../src/lib/programTranslationContract");
    const school = (await pool.query("INSERT INTO universities (name, country) VALUES ('TEST hold', 'TEST') RETURNING id")).rows[0].id;
    const id = (await pool.query("INSERT INTO programs (name, university_id) VALUES ('Review', $1) RETURNING id",[school])).rows[0].id;
    const source=normalizeProgramSourceContent({name:"Review"});
    const getLocale=async()=> (await pool.query("SELECT status,name,source_hash,attempts,is_manual FROM program_translations WHERE program_id=$1 AND locale='tr'",[id])).rows[0];
    const pending=await getLocale();
    assert.equal(pending.status,"queued");
    const prior=process.env.PROGRAM_TRANSLATION_WORKER_ENABLED;
    try {
      process.env.PROGRAM_TRANSLATION_WORKER_ENABLED="true";
      assert.equal(programTranslationWorkerEnabled(), false);
      startProgramTranslationWorker()();
      await assert.rejects(import("../src/workers/programTranslationWorker"),{message:PROGRAM_AUTOMATION_HOLD});
      assert.equal(await claimProgramTranslation("test-stopped"),null);
      await assert.rejects(translateProgramContent("tr", source), {code:PROGRAM_AUTOMATION_HOLD});
      const job={programId:id,locale:"tr" as const,sourceHash:pending.source_hash,attempts:1,source};
      assert.equal(await completeProgramTranslation(job,"test-stopped",source,{provider:"test",model:"test"}),false);
      await failProgramTranslation(job,"test-stopped","test",true);
      assert.deepEqual(await getLocale(),pending);
    } finally {
      if(prior===undefined) delete process.env.PROGRAM_TRANSLATION_WORKER_ENABLED;
      else process.env.PROGRAM_TRANSLATION_WORKER_ENABLED=prior;
    }
    const editor=await actor("admin");
    const url="/programs/"+id+"/translations";
    assert.equal((await request(editor,url,"GET")).status,200);
    assert.equal((await request(staff,url+"/tr","PUT",{name:"Denied"})).status,403);
    assert.equal((await request(editor,url+"/tr","PUT",{name:"Yönetim"})).status,200);
    const approved=await getLocale();
    assert.equal(approved.name,"Yönetim");
    assert.equal(approved.is_manual,true);
    assert.equal(approved.status,"published");
    assert.equal((await request(editor,url+"/retry","POST",{locales:["tr"]})).data.queued,0);
    assert.deepEqual(await getLocale(),approved);
    assert.equal((await request(editor,url+"/retry","POST",{locales:[]})).status,400);
    assert.equal((await request(editor,url+"/retry","POST",{locales:["fr"]})).data.queued,1);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE resource_id=$1 AND user_id=$2 AND action='program_translation.manual_publish'",[id,editor.id])).rowCount,1);
    await db.update(usersTable).set({permissionOverrides:{"catalog.edit":false}}).where(eq(usersTable.id,editor.id));
    assert.equal((await request(editor,url+"/tr","PUT",{name:"Denied"})).status,403);
    for(const path of [url+"/retry","/programs/translations/retry-failed","/programs/translations/reconcile"]) {
      assert.equal((await request(editor,path,"POST",{})).status,403);
    }
    assert.deepEqual(await getLocale(),approved);
  });

  await t.test("translation job reads and writes require a current human website administrator", async () => {
    const websiteAdmin = await actor("admin");
    const root = await actor("super_admin");
    const base = "/website/translation-jobs";
    for (const who of [root, websiteAdmin]) {
      const view = await request(who, base);
      assert.equal(view.status, 200);
      assert.match(view.cache ?? "", /no-store/);
      assert.equal((await request(who, base+"/bulk-action","POST",{ action:"publish", ids:[] })).status,400);
    }
    for (const who of [staff, manager, first.member]) {
      assert.equal((await request(who, base)).status,403);
      assert.equal((await request(who, base+"/bulk-action","POST",{ action:"publish",ids:[1] })).status,403);
      assert.equal((await request(who, base,"POST",{})).status,403);
    }
    await db.update(usersTable).set({isActive:false}).where(eq(usersTable.id,websiteAdmin.id));
    assert.ok([401,403].includes((await request(websiteAdmin,base)).status));
  });

  await t.test("visa and work boundaries bind the direct session, role, branch, application, evidence and eligible members", async () => {
    const {lockInteractiveActor,WriteAuthorityChanged} = await import("../src/lib/writeAuthority");
    const {managerApplicationInScope,requireVisaCaseScope,requestVisaActor,pendingVisaHelp,VISA_HELP_TTL_MS} = await import("../src/lib/visaPreparation/requestAuthority");
    const {readVisaStageContext} = await import("../src/lib/visaPreparation/stageContext");
    const {snapshotVisaLogo,resolveVisaReportBranding} = await import("../src/lib/visaPreparation/reportBranding");
    const {lockWorkRequest,withWorkRequest,validateWorkMembers,WorkError} = await import("../src/lib/workPipelines");
    const m = await actor("manager"), other = await actor("staff");
    await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,other.id));
    const [who] = await db.select().from(usersTable).where(eq(usersTable.id,m.id));
    const req={user:who,cookies:{sid:m.sid},headers:{}} as any;
    const c=await pool.connect();
    try {
      await c.query("BEGIN");
      await lockInteractiveActor(c, req);
      await withWorkRequest(req, async () => {
        await lockWorkRequest(c);
        await assert.rejects(validateWorkMembers(c, [staff.id]), WorkError);
        await validateWorkMembers(c, [staff.id], who.branchId!);
        await assert.rejects(validateWorkMembers(c, [other.id], who.branchId!), WorkError);
        await assert.rejects(validateWorkMembers(c, [first.member.id], who.branchId!), WorkError);
      });
      await assert.rejects(lockInteractiveActor(c, {...req,headers:{authorization:"Bearer disabled"}}),WriteAuthorityChanged);
      await assert.rejects(lockInteractiveActor(c, {...req,cookies:{sid:staff.sid}}),WriteAuthorityChanged);
      const add = async (studentId:number,branchId:number) => (await c.query(
        "INSERT INTO applications (student_id,branch_id,agent_id,stage) VALUES ($1,$2,$3,'submitted') RETURNING id",
        [studentId,branchId,first.id])).rows[0].id as number;
      const homeId=await add(mine.id,local.id), otherId=await add(foreign.id,away.id);
      const dossier = (applicationId:number,studentId:number) =>
        ({application:{recordBinding:{applicationId,studentId,agentId:first.id}}} as any);
      const home=dossier(homeId,mine.id), remote=dossier(otherId,foreign.id);
      const now = Date.now();
      const help = {id:"test-attempt", requirementCode:"passport", locale:"en", mode:"simulation", inputHash:"first"};
      const attempt = {...help, createdAt:new Date(now).toISOString(), status:"pending"};
      home.helpAttempts = [attempt];
      assert.equal(pendingVisaHelp(home,help,now), attempt);
      for (const change of [{id:"later"},{requirementCode:"other"},{locale:"tr"},{mode:"synthetic_provider"},{inputHash:"revised"}])
        assert.throws(()=>pendingVisaHelp(home,{...help,...change},now),/stale_revision/);
      assert.throws(()=>pendingVisaHelp(home,help,now+VISA_HELP_TTL_MS+1),/stale_revision/);
      for (const status of ["failed","completed","cancelled"]) {
        home.helpAttempts = [{...attempt,status}];
        assert.throws(()=>pendingVisaHelp(home,help,now),/stale_revision/);
      }
      delete home.helpAttempts;
      const subject={id:homeId,studentId:mine.id,stage:"submitted"};
      assert.equal(await managerApplicationInScope(c,req,homeId,mine.id), true);
      assert.equal(await managerApplicationInScope(c,req,homeId,foreign.id), false);
      assert.equal(await managerApplicationInScope(c,req,otherId,foreign.id), false);
      assert.equal(await managerApplicationInScope(c,{...req,user:{...who,role:"staff"}},homeId,mine.id),false);
      await requireVisaCaseScope(c,req,home);
      await assert.rejects(requireVisaCaseScope(c,req,remote), /not_found/);
      await assert.rejects(requestVisaActor(c,req,home,{id:staff.id,role:"manager",synthetic:false}),/forbidden/);
      assert.equal((await readVisaStageContext(c,undefined,subject)).stageKey,subject.stage);
      await assert.rejects(readVisaStageContext(c,undefined,{...subject,studentId:foreign.id}),/application_binding_changed/);
      await assert.rejects(readVisaStageContext(c,undefined,{...subject,stage:"new"}),/application_binding_changed/);
      assert.equal((await resolveVisaReportBranding(c,home)).ownerId,first.id);
      assert.equal((await resolveVisaReportBranding(c,remote)).owner,"platform");
      await assert.rejects(resolveVisaReportBranding(c,dossier(homeId,foreign.id)),/branding_owner_unavailable/);
      for(const logo of ["/objects/signed-contracts/test.png","/api/storage/objects/uploads/"+randomUUID(),
        "/objects/student-documents/private.png","/objects/uploads/../file.png"]) {
        await assert.rejects(snapshotVisaLogo(logo,{client:c,agencyUser:first.owner.id}),/branding_logo_(local_required|invalid)/);
      }
      await c.query("ROLLBACK");
      await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,m.id));
      await c.query("BEGIN");
      await assert.rejects(lockInteractiveActor(c,req),WriteAuthorityChanged);
      await assert.rejects(withWorkRequest(req,()=>lockWorkRequest(c)),(err:any)=>err instanceof WorkError && err.status===403);
    } finally { await c.query("ROLLBACK"); c.release(); }
  });

  await t.test("audit counts and summaries enforce current branch, assignment, all document parents and module access", async () => {
    const { auditLogsTable } = await import("@workspace/db");
    const reviewer = await actor("staff");
    const localAdmin = await actor("admin");
    const direct = await actor("super_admin");
    const clerk = await actor("agent_staff", first.id, ["students"]);
    const [own, remote] = await db.insert(studentsTable).values([
      { ...person(), assignedToId: reviewer.id, branchId: local.id, agentId: first.id },
      { ...person(), assignedToId: reviewer.id, branchId: away.id, agentId: first.id },
    ]).returning();
    const [app] = await db.insert(applicationsTable).values({
      branchId: away.id, studentId: remote.id, assignedToId: reviewer.id, agentId: first.id,
    }).returning();
    const [doc, mixed] = await db.insert(documentsTable).values([
      { studentId: own.id, name: "sensitive-test-name", type:"passport" },
      { studentId: own.id, applicationId: app.id, name:"sensitive-mixed", type:"passport" },
    ]).returning();
    // An arbitrary hex suffix can contain "fee", which is deliberately hidden from agency dashboards.
    const action = "check_review_" + own.id;
    const feeAction = "check_fee_" + own.id;
    await db.insert(auditLogsTable).values({ action:feeAction, userId:direct.id, resource:"student", resourceId:own.id });
    const [ownLog, remoteLog, docLog, mixedLog, unknownLog] = await db.insert(auditLogsTable).values([
      { resource:"student", resourceId:own.id }, { resource:"student", resourceId:remote.id },
      { resource:"document", resourceId:doc.id }, { resource:"document", resourceId:mixed.id },
      { resource:"system", resourceId:1 },
    ].map(row => ({ ...row, action, userId:direct.id, changes: JSON.stringify({ note:"sensitive-private-value" }), ipAddress:"192.0.2.1" }))).returning();
    const audit = "/audit?actionName=" + action;
    const dashboard = "/audit/dashboard?limit=20";
    const ids = (r: {data: any}) => r.data.data.filter((e:{action:string}) => e.action === action)
      .map((e:{id:number}) => e.id).sort((a:number,b:number)=>a-b);
    const branch = await request(localAdmin, audit);
    assert.equal(branch.status, 200);
    assert.equal(branch.cache, "private, no-store");
    assert.equal(branch.data.meta.total, 2);
    assert.deepEqual(ids(branch), [ownLog.id, docLog.id]);
    assert.doesNotMatch(JSON.stringify(branch.data), /sensitive-|192\.0\.2\.1/);
    assert.equal((await request(localAdmin, audit + "&resource=student&resourceId=" + remote.id)).data.meta.total, 0);
    assert.deepEqual(ids(await request(manager, audit)), [ownLog.id, docLog.id]);
    assert.deepEqual(ids(await request(direct, audit)), [ownLog.id, remoteLog.id, docLog.id, mixedLog.id, unknownLog.id]);
    assert.equal((await request(reviewer, audit)).status, 403);
    assert.deepEqual(ids(await request(reviewer, dashboard)), [ownLog.id, docLog.id]);
    const memberFeed = await request(clerk, dashboard);
    assert.deepEqual(ids(memberFeed), [ownLog.id]);
    assert.ok(!memberFeed.data.data.some((row:{action:string}) => row.action === feeAction));
    assert.deepEqual(ids(await request(second.owner, dashboard)), []);
    assert.deepEqual(ids(await request(first.owner, dashboard)), [ownLog.id, docLog.id]);
    await db.update(usersTable).set({permissionOverrides:{"documents.view":false}}).where(eq(usersTable.id,reviewer.id));
    assert.deepEqual(ids(await request(reviewer, dashboard)), [ownLog.id]);
    await db.update(usersTable).set({agentStaffPermissions:[]}).where(eq(usersTable.id,clerk.id));
    assert.deepEqual(ids(await request(clerk, dashboard)), []);
    await db.update(usersTable).set({permissionOverrides:{"audit.view":false}}).where(eq(usersTable.id,localAdmin.id));
    assert.equal((await request(localAdmin, audit)).status, 403);
    assert.equal((await request(localAdmin, "/audit/assignment-inconsistencies")).status, 403);
    await db.update(studentsTable).set({assignedToId:null}).where(eq(studentsTable.id,own.id));
    assert.deepEqual(ids(await request(reviewer, dashboard)), []);
  });

  await t.test("message files, cached previews and document writes follow current assignments", async t => {
    const { externalContactsTable, conversationsTable, messagesTable, auditLogsTable } = await import("@workspace/db");
    const { ObjectStorageService } = await import("../src/lib/objectStorage");
    const { inboxMediaSnapshot } = await import("../src/lib/inbox/documentIntakeScope");
    const fs = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { PDFDocument } = await import("pdf-lib");
    const tmp = await fs.mkdtemp(join(tmpdir(), "staging-inbox-doc-"));
    const prior = { ...process.env };
    process.env = { ...prior, STORAGE_LOCAL_DIR: tmp, STORAGE_DRIVER: "local" };
    t.after(async () => { process.env = prior; await fs.rm(tmp, { recursive: true, force: true }); });
    const staff = await actor("staff"), another = await actor("staff"), admin = await actor("admin");
    const [student, foreign] = await db.insert(studentsTable).values([
      { ...person(), branchId:local.id, assignedToId:staff.id },
      { ...person(), branchId:away.id, assignedToId:staff.id },
    ]).returning();
    const [contact] = await db.insert(externalContactsTable).values({
      channel:"web_chat", externalId:randomUUID(), studentId:student.id,
    }).returning();
    const [thread] = await db.insert(conversationsTable).values({
      channel:"web_chat", externalContactId:contact.id, assignedToId:staff.id, type:"external",
    }).returning();
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = Buffer.from(await pdf.save());
    const store = new ObjectStorageService();
    const key = await store.uploadBuffer({ subdir:"inbox", filename:"test.pdf", contentType:"application/pdf", buffer:bytes });
    const [msg] = await db.insert(messagesTable).values({
      conversationId: thread.id, content:"", channel:"web_chat", direction:"inbound", status:"received",
      metadata:{ attachments:[{ url:"/api/storage"+key, name:"test.pdf", mimeType:"application/pdf" }] },
    }).returning();
    const path = "/inbox/conversations/" + thread.id;
    const url = "/inbox/media/" + msg.id + "/0";
    const save = (who=staff, ownerId=student.id) => request(who, path+"/messages/"+msg.id+"/attachments/0/save-as-document",
      "POST", { ownerType:"student", ownerId, documentType:"diploma", force:true });
    const preview = url + "/pdf-thumb";
    const cacheDir = join(tmpdir(), "edcons-pdf-thumbs-v2");
    const identity = await inboxMediaSnapshot({user:{...staff,branchId:local.id,isActive:true,managingAgentId:null},
      cookies:{sid:staff.sid},headers:{},method:"GET"} as any, msg.id);
    assert.ok(identity);
    const cached = join(cacheDir, identity.revision+"-0.jpg");
    await fs.mkdir(cacheDir, { recursive:true, mode:0o700 });
    await fs.writeFile(cached, Buffer.from([255,216,255,217]), {flag:"wx"});
    t.after(async()=>{ await fs.unlink(cached); });
    assert.equal((await request(staff, preview)).status,200);
    assert.match((await request(staff, url)).cache ?? "", /no-store/);
    assert.equal((await request(another, preview)).status,404);
    assert.equal((await request(another, url)).status,404);
    assert.equal((await save(another)).status,403);
    assert.equal((await save(admin, foreign.id)).status,403);
    const assign = (assignedToId:number) => db.update(studentsTable).set({ assignedToId }).where(eq(studentsTable.id,student.id));
    await assign(another.id);
    assert.equal((await request(staff, preview)).status,404);
    assert.equal((await request(staff, url)).status,404);
    await assign(staff.id);
    const update = (permissionOverrides:Record<string,boolean>) =>
      db.update(usersTable).set({permissionOverrides}).where(eq(usersTable.id,staff.id));
    await update({"documents.upload":false});
    assert.equal((await save()).status,403);
    assert.equal((await request(staff,path+"/manual-document","POST",{ownerType:"student",ownerId:student.id,
      documentType:"diploma", fileKey:"/objects/student-documents/"+randomUUID(), mimeType:"application/pdf", sizeBytes:10})).status,403);
    await update({});
    const reader = ObjectStorageService.prototype.getObjectEntityFile;
    const pause = t.mock.method(ObjectStorageService.prototype, "getObjectEntityFile",
      async function(this: InstanceType<typeof ObjectStorageService>, path:string) {
        const result = await reader.call(this,path);
        await update({"documents.upload":false});
        return result;
      });
    assert.equal((await save()).status,403);
    pause.mock.restore();
    const docs = () => db.select().from(documentsTable).where(eq(documentsTable.sourceMessageId,msg.id));
    assert.equal((await docs()).length,0);
    await update({"documents.download":false,"students.view":false});
    const results = await Promise.all([save(),save()]);
    assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
    for (const result of results) assert.equal(result.data.fileKey,undefined);
    const records = await docs();
    assert.equal(records.length,1);
    assert.equal(records[0].studentId,student.id);
    assert.equal(records[0].status,"pending");
    const logs = await db.select().from(auditLogsTable).where(eq(auditLogsTable.userId,staff.id));
    assert.equal(logs.filter(row=>row.action==="inbox_save_as_document" && row.resourceId===records[0].id &&
      JSON.parse(row.changes!).branchId===local.id).length,1);
    await db.update(externalContactsTable).set({studentId:foreign.id}).where(eq(externalContactsTable.id,contact.id));
    assert.equal((await save(admin,foreign.id)).status,403);
    assert.equal((await request(admin,preview)).status,404);
    assert.equal((await docs()).length,1);
  });

  await t.test("inbox suggestions and manual matches share current owner, branch and role limits", async () => {
    const { externalContactsTable, conversationsTable, auditLogsTable } = await import("@workspace/db");
    const reviewer = await actor("staff"), other = await actor("staff"), admin = await actor("admin");
    const [own, remote, hidden] = await db.insert(studentsTable).values([
      { ...person(), branchId:local.id, assignedToId:reviewer.id },
      { ...person(), branchId:away.id, assignedToId:reviewer.id },
      { ...person(), branchId:local.id, assignedToId:other.id },
    ]).returning();
    const [contact] = await db.insert(externalContactsTable).values({
      channel:"web_chat", externalId:randomUUID(), email:remote.email,
    }).returning();
    const [thread] = await db.insert(conversationsTable).values({
      channel:"web_chat", externalContactId:contact.id, assignedToId:reviewer.id, type:"external", unmatched:true,
      needsHuman:true, botEnabled:false,
    }).returning();
    const path = "/inbox/conversations/" + thread.id;
    const inspect = (who = reviewer) => request(who, path + "/match-suggestions");
    const link = (entityId:number, who=reviewer, type="student") =>
      request(who, path + "/match", "POST", { type, entityId });
    assert.equal((await inspect(other)).status,404);
    const outOfScope = await inspect(admin);
    assert.equal(outOfScope.status,200);
    assert.deepEqual(outOfScope.data,{outcome:"none",candidates:[]});
    assert.equal((await link(remote.id, admin)).status,404);
    assert.equal((await link(remote.id)).status,404);
    assert.equal((await link(own.id, other)).status,404);
    assert.equal((await link(own.id, reviewer, "unexpected")).status,400);
    await db.update(usersTable).set({permissionOverrides:{"records.view_others":false}}).where(eq(usersTable.id,reviewer.id));
    assert.equal((await link(hidden.id)).status,404);
    await db.update(externalContactsTable).set({email:own.email}).where(eq(externalContactsTable.id,contact.id));
    const allowed = await inspect();
    assert.deepEqual(allowed.data.candidates.map((c:{id:number}) => c.id),[own.id]);
    assert.match(allowed.cache ?? "",/no-store/);
    await db.update(usersTable).set({permissionOverrides:{"students.view":false}}).where(eq(usersTable.id,reviewer.id));
    assert.deepEqual((await inspect()).data.candidates,[]);
    assert.equal((await link(own.id)).status,404);
    assert.equal((await db.select().from(externalContactsTable).where(eq(externalContactsTable.id,contact.id)))[0].studentId,null);
    await db.update(usersTable).set({permissionOverrides:{}}).where(eq(usersTable.id,reviewer.id));
    assert.equal((await link(own.id)).status,200);
    const [linked] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id,contact.id));
    assert.equal(linked.studentId,own.id);
    const [after] = await db.select().from(conversationsTable).where(eq(conversationsTable.id,thread.id));
    assert.equal(after.unmatched,false);
    assert.equal(after.botEnabled,false);
    assert.equal((await link(hidden.id,admin)).status,409);
    const entries = (await db.select().from(auditLogsTable).where(eq(auditLogsTable.resourceId,thread.id)))
      .filter(row => row.action === "match_conversation");
    assert.equal(entries.length,1);
    assert.equal(JSON.parse(entries[0].changes!).branchId,local.id);
  });

  await t.test("manual matching cannot turn an unrelated lead into a student or transfer staged files", async () => {
    const { externalContactsTable, conversationsTable, leadsTable } = await import("@workspace/db");
    const admin = await actor("admin");
    const [lead] = await db.insert(leadsTable).values({ ...person(), branchId:local.id }).returning();
    const [student] = await db.insert(studentsTable).values({ ...person(), branchId:local.id }).returning();
    const [file] = await db.insert(documentsTable).values({ leadId:lead.id, type:"passport", name:"synthetic" }).returning();
    const [contact] = await db.insert(externalContactsTable).values({
      channel:"web_chat", externalId:randomUUID(), leadId:lead.id,
    }).returning();
    const [thread] = await db.insert(conversationsTable).values({
      channel:"web_chat", externalContactId:contact.id, type:"external",
    }).returning();
    const path = "/inbox/conversations/" + thread.id;
    const result = await request(admin, path + "/match","POST",{type:"student",entityId:student.id});
    assert.equal(result.status,409);
    assert.equal((await db.select().from(documentsTable).where(eq(documentsTable.id,file.id)))[0].studentId,null);
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.id,lead.id)))[0].convertedStudentId,null);
    assert.equal((await db.select().from(externalContactsTable).where(eq(externalContactsTable.id,contact.id)))[0].studentId,null);
  });

  await t.test("both inbox creation controls conceal foreign duplicates, check grants and commit one fresh lead", async () => {
    const { externalContactsTable, conversationsTable, leadsTable } = await import("@workspace/db");
    const admin = await actor("admin");
    const [existing] = await db.insert(leadsTable).values({ ...person(), branchId:away.id }).returning();
    const [contact] = await db.insert(externalContactsTable).values({
      channel:"web_form", externalId:randomUUID(), displayName:"Synthetic Lead", email:existing.email,
    }).returning();
    const [thread] = await db.insert(conversationsTable).values({
      channel:"web_form", externalContactId:contact.id, type:"external", unmatched:true,
    }).returning();
    const path = "/inbox/conversations/" + thread.id;
    const smart = () => request(admin, path + "/create-lead","POST",{fullName:"Synthetic Lead"});
    const basic = () => request(admin, path + "/match/new-lead","POST",{});
    for (const submit of [smart,basic]) {
      const response = await submit();
      assert.equal(response.status,409);
      assert.deepEqual(response.data,{error:"MATCH_REVIEW_REQUIRED"});
    }
    await db.update(externalContactsTable).set({email:person().email}).where(eq(externalContactsTable.id,contact.id));
    await db.update(usersTable).set({permissionOverrides:{"leads.create":false}}).where(eq(usersTable.id,admin.id));
    assert.equal((await smart()).status,403);
    assert.equal((await basic()).status,403);
    await db.update(usersTable).set({permissionOverrides:{}}).where(eq(usersTable.id,admin.id));
    const [one,two] = await Promise.all([smart(),basic()]);
    assert.equal([one,two].filter(r => r.status === 201).length,1);
    assert.ok([one,two].every(r => [201,403,409].includes(r.status)));
    const [linked] = await db.select().from(externalContactsTable).where(eq(externalContactsTable.id,contact.id));
    assert.ok(linked.leadId);
    assert.equal((await db.select().from(leadsTable).where(eq(leadsTable.id,linked.leadId)))[0].branchId,local.id);
  });

  await t.test("AI suggestions, summaries and cache hits require the current assigned thread and branch", async () => {
    const { externalContactsTable, conversationsTable, messagesTable } = await import("@workspace/db");
    const { __setAiSummaryOverrideForTests, __setAiLeadSuggestionOverrideForTests } = await import("../src/routes/inbox");
    const reviewer = await actor("staff"), other = await actor("staff"), admin = await actor("admin");
    const [student] = await db.insert(studentsTable).values({ ...person(), branchId:local.id, assignedToId:reviewer.id }).returning();
    const [contact] = await db.insert(externalContactsTable).values({
      channel:"whatsapp", externalId:randomUUID(), studentId:student.id,
    }).returning();
    const [thread] = await db.insert(conversationsTable).values({
      channel:"whatsapp", externalContactId:contact.id, assignedToId:reviewer.id, type:"inbox",
      metadata:{aiSummary:{ content:"legacy-private", generatedAt:new Date().toISOString(),
        model:"test", generatedByUserId:reviewer.id, messageCount:1 }},
    }).returning();
    const subject = {conversationId:thread.id, channel:"whatsapp"};
    const [turn] = await db.insert(messagesTable).values([
      {...subject,direction:"inbound",content:"hello",status:"received"},
      {...subject,direction:"outbound",content:"failed-private",status:"failed"},
      {...subject,direction:"internal",channel:"internal",content:"staff-private",status:"sent"},
    ]).returning();
    const path = "/inbox/conversations/" + thread.id;
    const summarize = (who = reviewer) => request(who, path + "/summarize", "POST", {});
    const suggest = (who = reviewer) => request(who, path + "/lead-suggestion");
    const seen: string[] = [];
    __setAiLeadSuggestionOverrideForTests(async ({transcript}) => {
      seen.push(transcript);
      return {fullName:"Test Contact", email:null, fullNameConfidence:"high", emailConfidence:"low"};
    });
    __setAiSummaryOverrideForTests(async ({messages}) => {
      seen.push(messages.map(row => row.content).join(","));
      return {content:"summary", model:"test"};
    });
    try {
      const toggle = (who: typeof reviewer, enabled: boolean) => request(who, path + "/bot", "PATCH",{enabled});
      assert.equal((await toggle(other,true)).status,404);
      assert.equal((await toggle(reviewer,true)).status,200);
      assert.equal((await toggle(reviewer,false)).status,200);
      assert.equal((await suggest(other)).status,404);
      assert.equal((await summarize(other)).status,404);
      assert.equal((await suggest()).status,200);
      const first = await summarize();
      assert.equal(first.status,200);
      assert.equal(first.data.fromCache,false);
      assert.equal((await summarize()).data.fromCache,true);
      assert.deepEqual(seen,["[Customer] hello","hello"]);
      await db.update(messagesTable).set({content:"changed"}).where(eq(messagesTable.id,turn.id));
      assert.equal((await summarize()).data.fromCache,false);
      assert.equal(seen.at(-1),"changed");
      await db.update(studentsTable).set({branchId:away.id}).where(eq(studentsTable.id,student.id));
      assert.equal((await summarize()).status,404);
      assert.equal((await summarize(admin)).status,404);
      assert.equal((await suggest(admin)).status,404);
      assert.equal((await toggle(admin,true)).status,404);
      assert.equal(seen.length,3);
      await db.update(studentsTable).set({branchId:local.id}).where(eq(studentsTable.id,student.id));
      await db.update(messagesTable).set({content:"revision3"}).where(eq(messagesTable.id,turn.id));
      __setAiSummaryOverrideForTests(async () => {
        await db.update(studentsTable).set({assignedToId:other.id}).where(eq(studentsTable.id,student.id));
        return {content:"discarded", model:"test"};
      });
      const interrupted = await summarize();
      assert.equal(interrupted.status,403);
      assert.doesNotMatch(JSON.stringify(interrupted.data), /discarded/);
      const [after] = await db.select().from(conversationsTable).where(eq(conversationsTable.id,thread.id));
      assert.doesNotMatch(JSON.stringify(after.metadata), /discarded/);
      __setAiLeadSuggestionOverrideForTests(async () => {
        await db.update(externalContactsTable).set({isBlocked:true}).where(eq(externalContactsTable.id,contact.id));
        return { fullName:"discarded", email:null, fullNameConfidence:"high", emailConfidence:"low" };
      });
      const revoked = await suggest(other);
      assert.equal(revoked.status,403);
      assert.doesNotMatch(JSON.stringify(revoked.data), /discarded/);
    } finally {
      __setAiLeadSuggestionOverrideForTests(null);
      __setAiSummaryOverrideForTests(null);
    }
  });
  await t.test("synthetic merge rechecks branch, links, independent reviewer and active maker before applying",async()=>{
    const {previewStudentMergeReview,startStudentMergeReview,decideStudentMergeReview}=await import("../src/lib/studentMergeReview");
    const saved=process.env;
    const maker=await actor("super_admin"),checker=await actor("super_admin");
    const input={email:"inbox-merge-uat-"+randomUUID()+"@example.invalid",firstName:"Staff Inbox Merge UAT",lastName:"Pair"};
    const [a,b]=await db.insert(studentsTable).values([{...input,branchId:local.id},{...input,branchId:away.id}]).returning();
    const preview=()=>db.transaction(tx=>previewStudentMergeReview(tx,a.id,b.id));
    try {
      process.env={...saved,STUDENT_MERGE_REVIEW_ENABLED:"true",INBOX_STAFF_WORKFLOW_UAT_ENABLED:"true",
        CRM_CAMPAIGN_UAT_ENABLED:"true",APP_BASE_URL:"https://staging.findandstudy.com",RELEASE_ID:"staging-20261214T000000Z-0123456789ab"};
      assert.equal((await preview())?.blocker,"MERGE_OWNERSHIP_CONFLICT");
      await db.update(studentsTable).set({branchId:null}).where(eq(studentsTable.id,a.id));
      await db.update(studentsTable).set({branchId:null}).where(eq(studentsTable.id,b.id));
      assert.equal((await preview())?.blocker,"MERGE_OWNERSHIP_CONFLICT");
      for(const id of [a.id,b.id]) await db.update(studentsTable).set({branchId:local.id}).where(eq(studentsTable.id,id));
      const [linked]=await db.insert(applicationsTable).values({studentId:a.id,branchId:away.id}).returning();
      assert.equal((await preview())?.blocker,"MERGE_OWNERSHIP_CONFLICT");
      await db.update(applicationsTable).set({branchId:local.id}).where(eq(applicationsTable.id,linked.id));
      const hash=(await preview())?.planHash;
      assert.ok(hash);
      const review=await db.transaction(tx=>startStudentMergeReview(tx,maker.id,{sourceId:a.id,targetId:b.id,planHash:hash}));
      const decide=(by:number,action:"approve"|"revert")=>db.transaction(
        tx=>decideStudentMergeReview(tx,by,review.id,hash,action),{isolationLevel:"serializable"});
      await assert.rejects(decide(maker.id,"approve"),/MERGE_DIFFERENT_REVIEWER_REQUIRED/);
      await db.update(usersTable).set({isActive:false}).where(eq(usersTable.id,maker.id));
      await assert.rejects(decide(checker.id,"approve"),/MERGE_REQUESTER_CHANGED/);
      await db.update(usersTable).set({isActive:true}).where(eq(usersTable.id,maker.id));
      assert.equal((await decide(checker.id,"approve")).state,"applied");
      assert.equal((await decide(checker.id,"revert")).state,"reverted");
      assert.equal((await db.select().from(applicationsTable).where(eq(applicationsTable.id,linked.id)))[0].studentId,a.id);
    } finally { process.env=saved; }
  });
  await t.test("passport tickets bind the student and branch, and the final review locks live grants", async () => {
    const {passportRenewalTicket,createPassportRenewalHold,verifyPassportRenewalTicket,
      storePassportReplacement,passportReviewGrants,finishPassportRenewal}=await import("../src/lib/passportRenewal");
    const {applicationPassportRenewalsTable: renewals}=await import("@workspace/db");
    const {WriteAuthorityChanged}=await import("../src/lib/writeAuthority");
    const reviewer=await actor("staff");
    const overrides=Object.fromEntries(passportReviewGrants.map(k=>[k,true]));
    await db.update(usersTable).set({permissionOverrides:overrides}).where(eq(usersTable.id,reviewer.id));
    const profile=person();
    const [account]=await db.insert(usersTable).values({...profile,role:"student",isActive:true,emailVerified:true}).returning();
    const [subject]=await db.insert(studentsTable).values({...profile,userId:account.id,branchId:local.id,assignedToId:reviewer.id}).returning();
    const [app]=await db.insert(applicationsTable).values({studentId:subject.id,branchId:local.id,assignedToId:reviewer.id}).returning();
    await db.transaction(tx=>createPassportRenewalHold(tx,app,"inquiry",{reason:"expired",consent:{email:true,whatsapp:false}}));
    const {passportNoticeRecipients,deliverStagingPassportRenewalNotices}=await import("../src/lib/passportRenewalStagingDelivery");
    const recipients=()=>db.select().from(passportNoticeRecipients([profile.email]));
    assert.equal((await recipients()).length,1);
    await assert.rejects(deliverStagingPassportRenewalNotices([profile.email]),/SCOPE_REQUIRED/);
    const [renewal]=await db.select().from(renewals).where(eq(renewals.applicationId,app.id));
    const token=passportRenewalTicket(app.id,renewal.createdAt,subject.id,local.id);
    const ticket=await verifyPassportRenewalTicket(token);
    assert.ok(ticket);
    assert.equal(await verifyPassportRenewalTicket(passportRenewalTicket(app.id,renewal.createdAt,foreign.id,local.id)),null);
    await db.update(applicationsTable).set({branchId:away.id}).where(eq(applicationsTable.id,app.id));
    const file={base64:"VGVzdA==",mime:"application/pdf",size:4};
    assert.equal(await verifyPassportRenewalTicket(token),null);
    assert.equal((await recipients()).length,0);
    assert.equal(await storePassportReplacement(ticket,file),false);
    await db.update(applicationsTable).set({branchId:local.id}).where(eq(applicationsTable.id,app.id));
    assert.equal(await storePassportReplacement(ticket,file),"received");
    const [uploaded]=await db.select().from(renewals).where(eq(renewals.applicationId,app.id));
    const {currentPassport}=await import("../src/lib/passportRenewalAi");
    const {createHash}=await import("node:crypto");
    const hash=createHash("sha256").update(file.base64).digest("hex");
    const read={applicationId:app.id,documentId:uploaded.replacementDocumentId!};
    assert.equal((await currentPassport(read,hash)).length,1);
    assert.equal((await currentPassport(read,hash+"1")).length,0);
    await db.update(studentsTable).set({branchId:away.id}).where(eq(studentsTable.id,subject.id));
    assert.equal((await currentPassport(read,hash)).length,0);
    await db.update(studentsTable).set({branchId:local.id}).where(eq(studentsTable.id,subject.id));
    const req={user:{...reviewer,isActive:true,branchId:local.id,managingAgentId:null},cookies:{sid:reviewer.sid},headers:{}} as any;
    const verify=()=>finishPassportRenewal(app.id,uploaded.replacementDocumentId!,req,"T12345678","2036-12-31",null,[],app);
    await db.update(usersTable).set({permissionOverrides:{...overrides,"documents.verify":false}}).where(eq(usersTable.id,reviewer.id));
    await assert.rejects(verify(),WriteAuthorityChanged);
    await db.update(usersTable).set({permissionOverrides:overrides}).where(eq(usersTable.id,reviewer.id));
    assert.equal(await verify(),true);
    assert.equal((await currentPassport(read,hash)).length,0);
    assert.equal((await recipients()).length,0);
    assert.equal(await verify(),false);
    assert.equal(await storePassportReplacement(ticket,file),false);
  });
  await t.test("the initial package is a ceiling, never a source of new grants during a write", async () => {
    const { bindRequestPackage, getEffectivePermissionSet, currentMemberSwitches, userHasPermission } = await import("../src/lib/permissions");
    const { lockWriteActor, WriteAuthorityChanged } = await import("../src/lib/writeAuthority");
    const clerk = await actor("staff");
    const issue = (keys: string[]) => {
      const user = { ...clerk, isActive: true, branchId: local.id, managingAgentId: null };
      const raw = new Set(keys);
      const view = bindRequestPackage(user, raw, new Set(["students"]));
      assert.deepEqual(view.switches, []);
      raw.add("documents.download");
      view.grants.push("documents.download");
      return { user, cookies: { sid: clerk.sid }, headers: {} } as any;
    };
    const before = issue(["students.view","unknown.permission"]);
    assert.deepEqual([...(await getEffectivePermissionSet(before.user))], ["students.view"]);
    assert.equal(await userHasPermission(before.user, "unknown.permission"), false);
    assert.throws(() => bindRequestPackage(before.user, new Set(["documents.download"]), new Set()), /already_bound/);
    const authorize = (req: any, key: string) => db.transaction(tx => lockWriteActor(tx, req, [key]));
    await authorize(before,"students.view");
    await assert.rejects(authorize(before,"documents.download"), WriteAuthorityChanged);
    const fresh = issue(["documents.download"]);
    await authorize(fresh,"documents.download");
    await db.update(usersTable).set({ permissionOverrides: { "documents.download": false } }).where(eq(usersTable.id,clerk.id));
    await assert.rejects(authorize(fresh,"documents.download"), WriteAuthorityChanged);
    before.user.role = "super_admin";
    assert.equal((await getEffectivePermissionSet(before.user)).size, 0);
    await assert.rejects(authorize(before,"students.view"), WriteAuthorityChanged);
    const member = await actor("agent_staff", first.id, ["students","documents"]);
    const context = { ...member, branchId: local.id, managingAgentId: first.id };
    bindRequestPackage(context, new Set(), new Set(["students"]));
    assert.deepEqual([...(await currentMemberSwitches(context))], ["students"]);
    await db.update(usersTable).set({ agentStaffPermissions: ["documents"] }).where(eq(usersTable.id, member.id));
    assert.equal((await currentMemberSwitches(context)).size, 0);
  });
  await t.test("sub-agency authority requires a common active office, including after a partial unlink", async () => {
    const { currentMemberSwitches } = await import("../src/lib/permissions");
    const { getVisibleBranchIds } = await import("../src/lib/branchScope");
    const parent = await agency("agent"), sub = await agency("sub_agent",parent.id);
    const member = { ...sub.member, branchId:local.id, managingAgentId:sub.id };
    await db.insert(agentBranchesTable).values({agentId:sub.id, branchId:away.id});
    const { currentApplicationAgencyAuthority } = await import("../src/lib/applicationAgencyAuthority");
    const { portalApplicationScope } = await import("../src/lib/portalAccess");
    const owner = { ...sub.owner, managingAgentId:null };
    const [viewer] = await db.select().from(usersTable).where(eq(usersTable.id,sub.owner.id));
    const [demo] = await db.insert(studentsTable).values({...person(),agentId:sub.id,branchId:away.id}).returning();
    const [app] = await db.insert(applicationsTable).values({studentId:demo.id,agentId:sub.id,branchId:away.id}).returning();
    const canSee = async () => (await db.select({id:applicationsTable.id}).from(applicationsTable)
      .where(await portalApplicationScope(viewer))).some(row=>row.id===app.id);
    const authority = () => db.transaction(tx=>currentApplicationAgencyAuthority(tx,owner,sub.id,away.id));
    assert.equal(await canSee(),false);
    await assert.rejects(authority(),{status:403});
    assert.deepEqual(await getVisibleBranchIds(member.id,member.role,member), [local.id]);
    assert.equal((await getAgentNotificationRecipientIds(sub.id,{branchId:away.id,permission:"applications"})).length,0);
    await db.update(agentBranchesTable).set({branchId:away.id}).where(eq(agentBranchesTable.agentId,parent.id));
    assert.deepEqual(await getVisibleBranchIds(member.id,member.role,member), [away.id]);
    assert.equal(await canSee(),true);
    assert.equal(await authority(),sub.id);
    await db.delete(agentBranchesTable).where(eq(agentBranchesTable.agentId,parent.id));
    await db.insert(agentBranchesTable).values({agentId:parent.id,branchId:local.id});
    await db.delete(agentBranchesTable).where(eq(agentBranchesTable.agentId,sub.id));
    await db.insert(agentBranchesTable).values({agentId:sub.id,branchId:away.id});
    assert.deepEqual(await getAgentVisibleIds(parent.owner.id,"agent"),[parent.id]);
    assert.deepEqual(await getAgentVisibleIds(sub.owner.id,"sub_agent"),[]);
    assert.deepEqual(await getAgentNotificationRecipientIds(sub.id),[]);
    assert.equal((await currentMemberSwitches(member)).size,0);
  });
  await t.test("document labels and extensions never inherit object properties or bidi overrides",async()=>{
    const { getDocLabel, normalizeDocumentTypeKey, buildDocName } = await import("../src/lib/docNaming");
    for (const key of ["__proto__","constructor","toString"]) {
      assert.equal(typeof getDocLabel(key),"string");
      assert.equal(normalizeDocumentTypeKey(key),key.toLowerCase());
      assert.doesNotMatch(buildDocName("Test",key,key),/native code|object Object/);
    }
    const name=buildDocName("Test/\\Name\u202e","passport","application/pdf");
    assert.doesNotMatch(name,/[\/\\\u202e]/);
    assert.match(name,/\.pdf$/);
  });

  await t.test("operations totals, pagination, record assignments and documents share the live branch scope",async()=>{
    const admin = await actor("admin");
    const marker = "scope"+randomUUID().slice(0,8);
    const [own,other,broken,orphan] = await db.insert(applicationsTable).values([
      {studentId:mine.id,branchId:local.id},{studentId:foreign.id,branchId:away.id},
      {studentId:foreign.id,branchId:local.id},{studentId:mine.id,branchId:null},
    ].map(record=>({...record,assignedToId:staff.id,deadline:"2000-01-01",programName:marker}))).returning();
    await db.insert(documentsTable).values([mine,foreign].map(s=>({studentId:s.id,name:marker,
      status:"pending",type:"other",fileData:"dGVzdA==",mimeType:"text/plain"})));
    const work = async (source:string, who=admin) => {
      const page=await request(who,"/operations/work-items?source="+source+"&search="+marker+"&limit=1");
      assert.equal(page.status,200);
      return page.data;
    };
    const change = (apps:boolean,docs:boolean,others:boolean) => db.update(usersTable).set({permissionOverrides:{
      "applications.view":apps,"documents.view":docs,"records.view_others":others,"records.view_unassigned":true,
    }}).where(eq(usersTable.id,admin.id));
    await change(true,true,true);
    const apps=await work("application");
    assert.equal(apps.meta.total,1);
    assert.equal(apps.items[0].applicationId,own.id);
    assert.equal(apps.meta.nextCursor,null);
    assert.equal((await work("document")).meta.total,1);
    assert.equal((await work("application",staff)).meta.total,1);
    await change(true,false,false);
    assert.equal((await work("application")).meta.total,0);
    assert.equal((await work("document")).summary.documents,0);
    await change(false,true,true);
    assert.equal((await work("application")).summary.applications,0);
    assert.equal((await work("document")).meta.total,1);
    await change(true,true,true);
    await db.update(applicationsTable).set({branchId:away.id}).where(eq(applicationsTable.id,own.id));
    assert.equal((await work("application")).meta.total,0);
    assert.ok(other.id && broken.id && orphan.id);
  });

  await t.test("task commands, notes, recipients and queue share the original record boundary",async()=>{
    const { tasksTable, applicationPassportRenewalsTable }=await import("@workspace/db");
    const { scopedNotificationRecipients }=await import("../src/lib/notifications/notificationScope");
    const admin=await actor("admin"), outsider=await actor("staff"), peer=await actor("staff");
    const mark="testtask"+randomUUID().slice(0,8);
    await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,outsider.id));
    await db.update(usersTable).set({permissionOverrides:{"applications.view":true,"documents.view":true,
      "records.view_unassigned":true,"records.view_others":true}}).where(eq(usersTable.id,admin.id));
    const [s]=await db.insert(studentsTable).values({...person(),branchId:local.id,assignedToId:peer.id}).returning();
    const [mineApp,awayApp]=await db.insert(applicationsTable).values([
      {studentId:s.id,branchId:local.id,assignedToId:peer.id},
      {studentId:foreign.id,branchId:away.id,agentId:first.id,assignedToId:outsider.id}
    ]).returning();
    const [localTask,remoteTask,unknown]=await db.insert(tasksTable).values([peer.id,null,null].map(assignedTo=>({
      assignedTo,dueDate:"2000-01-01",title:mark
    }))).returning();
    await db.insert(applicationPassportRenewalsTable).values([mineApp,awayApp].map((app,i)=>({
      applicationId:app.id,taskId:[localTask,remoteTask][i].id,reason:"expired" as const,resumeStage:"inquiry"
    })));
    const list=async(who=admin)=>(await request(who,"/tasks")).data.data.filter((row:any)=>row.title===mark).map((row:any)=>row.id);
    const counts=async()=>(await request(admin,"/operations/work-items?source=task&search="+mark)).data.meta.total;
    assert.deepEqual(await list(),[localTask.id]);
    assert.equal(await counts(),1);
    assert.equal((await request(admin,"/tasks/assignees")).data.data.some((u:any)=>u.id===outsider.id),false);
    const assigned={event:"task.assigned",data:{taskId:localTask.id}};
    assert.deepEqual((await scopedNotificationRecipients(assigned,[admin.id,outsider.id,peer.id])).map(u=>u.id),[peer.id]);
    assert.equal((await request(admin,"/tasks","POST",{title:mark,assignedTo:outsider.id})).status,403);
    assert.equal((await request(admin,"/tasks/"+remoteTask.id,"PUT",{title:"hidden"})).status,404);
    assert.equal((await request(admin,"/tasks/"+remoteTask.id+"/notes","POST",{text:"hidden"})).status,404);
    assert.equal((await request(admin,"/tasks/"+unknown.id,"DELETE")).status,403);
    assert.equal((await request(admin,"/tasks/bulk-archive","POST",{ids:[localTask.id,remoteTask.id]})).status,403);
    assert.deepEqual(await list(),[localTask.id]);
    assert.equal((await request(admin,"/tasks/"+localTask.id,"PUT",{assignedTo:admin.id})).status,403);
    const note=await request(admin,"/tasks/"+localTask.id+"/notes","POST",{text:"TEST scope",mentions:[outsider.id]});
    assert.equal(note.status,201);
    assert.equal(note.data.taskNotes[0].mentions,undefined);
    assert.equal((await request(admin,"/tasks/"+localTask.id+"/notes/"+note.data.taskNotes[0].id,"DELETE")).status,200);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE resource='task' AND resource_id=$1 AND action in ('task.note.create','task.note.delete')",[localTask.id])).rows[0].n,2);
    await db.update(usersTable).set({permissionOverrides:{"documents.view":false}}).where(eq(usersTable.id,admin.id));
    assert.deepEqual(await list(),[]);
    assert.equal(await counts(),0);
    await db.update(studentsTable).set({branchId:away.id}).where(eq(studentsTable.id,s.id));
    assert.deepEqual(await scopedNotificationRecipients(assigned,[peer.id]),[]);
    const create=await request(admin,"/tasks","POST",{title:mark});
    assert.equal(create.status,201);
    assert.deepEqual(await list(),[create.data.id]);
    assert.equal((await request(admin,"/tasks/"+create.data.id,"DELETE")).status,200);
    assert.equal((await request(admin,"/tasks/restore/"+create.data.id,"POST",{})).status,200);
    assert.equal((await request(admin,"/tasks/bulk-archive","POST",{ids:[create.data.id]})).status,200);
  });

  await t.test("bound visa cases check the current agency chain and document switch under lock",async()=>{
    const { readVisaStageContext } = await import("../src/lib/visaPreparation/stageContext");
    const { resolveVisaPortalActor } = await import("../src/lib/visaPreparation/portalIdentity");
    const { readSyntheticApplication } = await import("../src/lib/visaPreparation/applicationBridge");
    const parent=await agency("agent"), partner=await agency("sub_agent",parent.id);
    const member=await actor("agent_staff",parent.id,["applications","documents"]);
    const synthetic = () => "test-"+randomUUID()+"@example.invalid";
    for (const id of [parent.owner.id, partner.owner.id, member.id]) {
      await db.update(usersTable).set({email:synthetic()}).where(eq(usersTable.id,id));
    }
    await db.update(agentsTable).set({email:synthetic(),notes:"TEST agency"}).where(eq(agentsTable.id,partner.id));
    const [student]=await db.insert(studentsTable).values({
      firstName:"TEST",lastName:"Visa",email:synthetic(),agentId:partner.id,branchId:local.id,
    }).returning();
    const [record]=await db.insert(applicationsTable).values({
      studentId:student.id,agentId:partner.id,branchId:local.id,notes:"TEST application",
    }).returning();
    const [lead] = (await pool.query(`INSERT INTO leads(first_name,last_name,email,converted_student_id,branch_id)
      VALUES ('TEST','Visa',$1,$2,$3) RETURNING id`,[synthetic(),student.id,local.id])).rows;
    const item = {application:{recordBinding:{studentId:student.id,applicationId:record.id}}} as Parameters<typeof resolveVisaPortalActor>[1];
    const client=await pool.connect();
    const access=async()=> (await resolveVisaPortalActor(client,item,{id:member.id,role:"agent_staff",synthetic:true})).recordAccess;
    try {
      assert.equal((await readSyntheticApplication(client,record.id)).id,record.id);
      const source=() => readVisaStageContext(client,{entityType:"lead",recordId:String(lead.id)},record);
      assert.equal((await source()).trigger?.entityType,"lead");
      await pool.query("UPDATE leads SET branch_id=$2 WHERE id=$1",[lead.id,away.id]);
      await assert.rejects(source(),/application_binding_changed/);
      assert.equal((await access())?.agencyDocuments,true);
      await db.update(usersTable).set({permissionOverrides:{documents:false}}).where(eq(usersTable.id,member.id));
      const restricted=await access();
      assert.equal(restricted?.agency,true);
      assert.equal(restricted?.agencyDocuments,false);
      await db.update(usersTable).set({permissionOverrides:{applications:false}}).where(eq(usersTable.id,member.id));
      assert.equal((await access())?.agency,false);
      await db.update(usersTable).set({permissionOverrides:null}).where(eq(usersTable.id,member.id));
      for (const id of [parent.id,partner.id]) {
        await db.update(agentBranchesTable).set({branchId:away.id}).where(eq(agentBranchesTable.agentId,id));
        assert.equal((await access())?.agency,false);
        if (id===partner.id) await assert.rejects(readSyntheticApplication(client,record.id),/synthetic_application_required/);
        await db.update(agentBranchesTable).set({branchId:local.id}).where(eq(agentBranchesTable.agentId,id));
      }
      assert.equal((await access())?.agency,true);
      await db.update(applicationsTable).set({branchId:away.id}).where(eq(applicationsTable.id,record.id));
      assert.equal(await access(),undefined);
      await assert.rejects(readSyntheticApplication(client,record.id),/synthetic_application_required/);
    } finally { client.release(); }
  });

  await t.test("portal cancellation locks active parents and authority, excludes other scopes and rolls back with the receipt", async () => {
    const { portalSubmissionsTable: queue } = await import("@workspace/db");
    const editor = await actor("staff");
    const [localCase,awayCase]=await db.insert(applicationsTable).values([
      {studentId:mine.id,assignedToId:editor.id,branchId:local.id},
      {studentId:foreign.id,assignedToId:editor.id,branchId:away.id},
    ]).returning();
    const item = (p:typeof localCase) => ({ applicationId:p.id,studentId:p.studentId,universityKey:"test-"+randomUUID(),universityName:"TEST",enqueuedBy:editor.id });
    const [single,ready,other,tenant,running,mixed]=await db.insert(queue).values([
      item(localCase),item(localCase),item(awayCase),{...item(localCase),organizationId:777},
      {...item(localCase),status:"running" as const},{...item(localCase),studentId:foreign.id},
    ]).returning();
    const status = async(id:number)=>(await db.select({status:queue.status}).from(queue).where(eq(queue.id,id)))[0].status;
    const cancel = (id:number)=>request(editor,"/portal-submissions/"+id+"/cancel","POST",{});
    const bulk=()=>request(editor,"/portal-submissions/bulk-cancel","POST",{ids:[ready.id,other.id,tenant.id,running.id,mixed.id]});
    for (const row of [other,tenant,mixed]) assert.equal((await cancel(row.id)).status,404);
    assert.equal((await cancel(running.id)).status,409);
    const name="test_portal_editor_"+editor.id;
    await pool.query("CREATE FUNCTION "+name+"() RETURNS trigger LANGUAGE plpgsql AS $deny$ BEGIN "+
      "UPDATE users SET permission_overrides='{\"applications.edit\":false}'::jsonb WHERE id=NEW.user_id; RETURN NEW; END $deny$");
    try {
      await pool.query("CREATE TRIGGER "+name+" BEFORE INSERT ON audit_logs FOR EACH ROW WHEN "+
        "(NEW.user_id="+editor.id+" AND NEW.action IN ('cancel_portal_submission','bulk_cancel_portal_submissions')) EXECUTE FUNCTION "+name+"()");
      assert.equal((await cancel(single.id)).status,403);
      assert.equal((await bulk()).status,403);
      assert.equal(await status(single.id),"queued");
      assert.equal(await status(ready.id),"queued");
      assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE user_id=$1 AND action IN ('cancel_portal_submission','bulk_cancel_portal_submissions')",[editor.id])).rowCount,0);
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS "+name+" ON audit_logs");
      await pool.query("DROP FUNCTION "+name+"()");
    }
    const attempts=await Promise.all([cancel(single.id),cancel(single.id)]);
    assert.deepEqual(attempts.map(result=>result.status).sort(),[200,409]);
    const result=await bulk();
    assert.equal(result.status,200);
    assert.deepEqual(result.data.ids,[ready.id]);
    for (const row of [single,ready]) assert.equal(await status(row.id),"canceled");
    for (const row of [other,tenant,mixed]) assert.equal(await status(row.id),"queued");
    assert.equal(await status(running.id),"running");
    const receipt = await pool.query("SELECT action,changes FROM audit_logs WHERE user_id=$1 AND action IN ('cancel_portal_submission','bulk_cancel_portal_submissions')",[editor.id]);
    assert.equal(receipt.rowCount,2);
    assert.deepEqual(JSON.parse(receipt.rows.find(row=>row.action==='bulk_cancel_portal_submissions').changes),{requestedCount:5,canceled:[ready.id]});
  });

  await t.test("portal commands require current admin authority and a matching job receipt, never a passive GET", async () => {
    const {portalUniversitiesTable,portalWorkerJobsTable,sessionsTable} = await import("@workspace/db");
    const {recordPortalWorkerHeartbeat,claimNextPortalWorkerJob,assertCurrentPortalCommand,
      completePortalWorkerJob} = await import("@workspace/portal-runner");
    const original = process.env.RELEASE_ID;
    const releaseId = "isolated-" + randomUUID();
    process.env.RELEASE_ID = releaseId;
    try {
      const admin = await actor("admin"), secondAdmin = await actor("admin"), root = await actor("super_admin");
      const [school] = await db.insert(portalUniversitiesTable).values({universityName:"TEST SITE",
        universityKey:"mock_"+randomUUID().replaceAll("-",""),adapterKey:"mock",isActive:true}).returning();
      const workerId = "offline-" + randomUUID();
      await recordPortalWorkerHeartbeat({workerId,releaseId,executionModes:new Set(["test_login","program_catalog_sync","status_check"])});
      const login = "/portal-universities/"+school.id+"/test-login";
      const sweep = "/portal-automation/status-sync/run";
      const program = "/portal-automation/universities/"+school.universityKey+"/program-options?refresh=1";
      const count = async () => (await db.select({id:portalWorkerJobsTable.id}).from(portalWorkerJobsTable)
        .where(eq(portalWorkerJobsTable.requestedReleaseId,releaseId))).length;
      const grant = (edit:boolean) => db.update(usersTable).set({permissionOverrides:{"settings.edit":edit}})
        .where(eq(usersTable.id,admin.id));
      await grant(false);
      assert.equal((await request(admin,program)).status,200);
      assert.equal((await request(admin,program,"POST",{})).status,403);
      assert.equal((await request(admin,login,"POST",{})).status,403);
      assert.equal(await count(),0);
      await grant(true);
      assert.equal((await request(admin,program)).status,200);
      assert.equal((await request(admin,sweep,"POST",{})).status,403);
      assert.equal(await count(),0);
      const requestKey = randomUUID();
      const start = await request(admin,login,"POST",{requestKey});
      assert.equal(start.status,202,JSON.stringify(start.data));
      const replay = await request(admin,login,"POST",{requestKey});
      assert.equal(replay.data.jobId,start.data.jobId);
      assert.equal(replay.data.replay,true);
      assert.equal((await request(secondAdmin,login,"POST",{requestKey})).status,409);
      assert.equal((await request(secondAdmin,"/portal-worker-jobs/"+start.data.jobId)).status,404);
      assert.equal((await request(admin,"/portal-worker-jobs/"+start.data.jobId)).status,200);
      assert.equal(await count(),1);
      const claimed = await claimNextPortalWorkerJob({workerId,supportedKinds:["test_login"]});
      assert.ok(claimed);
      assert.equal(claimed.id,start.data.jobId);
      assert.ok(!JSON.stringify(claimed.payload).includes(admin.sid));
      await assertCurrentPortalCommand(claimed,workerId);
      await assert.rejects(assertCurrentPortalCommand(claimed,workerId+"-other"),/PORTAL_COMMAND_STALE/);
      await assert.rejects(completePortalWorkerJob({job:{...claimed,attempts:claimed.attempts+1},workerId}),/LEASE_LOST/);
      await assert.rejects(completePortalWorkerJob({job:{...claimed,payload:{}},workerId}),/LEASE_LOST/);
      await grant(false);
      await assert.rejects(assertCurrentPortalCommand(claimed,workerId),/PORTAL_COMMAND_STALE/);
      await grant(true);
      await db.update(portalUniversitiesTable).set({verificationGeneration:school.verificationGeneration+1})
        .where(eq(portalUniversitiesTable.id,school.id));
      await assert.rejects(assertCurrentPortalCommand(claimed,workerId),/PORTAL_COMMAND_STALE/);
      assert.equal((await request(admin,program,"POST",{})).status,202);
      const refresh = await claimNextPortalWorkerJob({workerId,supportedKinds:["program_catalog_sync"]});
      assert.ok(refresh);
      await assertCurrentPortalCommand(refresh,workerId);
      await db.delete(sessionsTable).where(eq(sessionsTable.sid,admin.sid));
      await assert.rejects(assertCurrentPortalCommand(refresh,workerId),/PORTAL_COMMAND_STALE/);
      assert.equal((await request(root,sweep,"POST",{})).status,202);
      const manual = await claimNextPortalWorkerJob({workerId,supportedKinds:["status_sweep"]});
      assert.ok(manual);
      await assertCurrentPortalCommand(manual,workerId);
      await db.update(usersTable).set({role:"admin"}).where(eq(usersTable.id,root.id));
      await assert.rejects(assertCurrentPortalCommand(manual,workerId),/PORTAL_COMMAND_STALE/);
    } finally {
      if (original === undefined) delete process.env.RELEASE_ID;
      else process.env.RELEASE_ID = original;
    }
  });

  await t.test("settings access is rechecked independently of the admin role", async () => {
    const admin = await actor("admin");
    const change = (view:boolean, edit:boolean) => db.update(usersTable).set({
      permissionOverrides:{"settings.view":view,"settings.edit":edit},
    }).where(eq(usersTable.id,admin.id));
    await change(true,false);
    for (const url of ["/ai-bots","/ai-defaults","/communication-pipelines"]) {
      assert.equal((await request(admin,url)).status,200,url);
    }
    for (const url of ["/ai-bots","/communication-pipelines","/portal-program-fallbacks","/portal-automation/university-exclusions"]) {
      assert.equal((await request(admin,url,"POST",{})).status,403,url);
    }
    assert.equal((await request(admin,"/ai-defaults/test","PUT",{})).status,403);
    await change(false,true);
    for (const url of ["/ai-bots","/ai-defaults","/communication-pipelines","/portal-program-fallbacks","/portal-automation/university-exclusions"]) {
      assert.equal((await request(admin,url)).status,403,url);
    }
    assert.equal((await request(admin,"/ai-bots","POST",{})).status,403);
    await change(true,true);
    assert.equal((await request(admin,"/ai-bots","POST",{})).status,400);
    assert.equal((await request(staff,"/ai-bots")).status,403);
  });

  await t.test("routing, inbox and quality cannot bypass live settings grants or restore revoked automation", async () => {
    const {channelAccountsTable,knowledgeSourcesTable}=await import("@workspace/db");
    const admin = await actor("admin"), owner = await actor("super_admin");
    const change = (view:boolean, edit:boolean) => db.update(usersTable).set({
      permissionOverrides:{"settings.view":view,"settings.edit":edit},
    }).where(eq(usersTable.id,admin.id));
    const named = () => ({ slug:"cfg-"+randomUUID(), name:"Synthetic AI" });
    await change(true,true);
    const bot = await request(admin,"/ai-bots","POST",named());
    assert.equal(bot.status,201);
    const id = bot.data.bot.id;
    const config = "/ai-bots/"+id+"/config", inbox = "/inbox/ai-agent/config?aiBotId="+id;
    const scope = "/inbox/knowledge-sources/program-scope?aiBotId="+id;
    const source = {isActive:true,scope:{enabled:true,countries:["TR"],universityTypes:"all"}};
    await change(true,false);
    for(const path of [config, inbox, scope]) {
      assert.equal((await request(admin,path)).status,200,path);
      assert.equal((await request(admin,path,"PUT",source)).status,403,path);
    }
    assert.equal((await request(admin,"/quality/settings","PATCH",{selfVisible:true})).status,403);
    await change(false,true);
    for(const path of [config,inbox,scope]) assert.equal((await request(admin,path)).status,403,path);
    await change(true,true);
    assert.equal((await request(owner,config,"PUT",{enabled:false,externalAutoReplyEnabled:false})).status,200);
    for(const path of [config,inbox]) {
      assert.equal((await request(admin,path,"PUT",{enabled:true,externalAutoReplyEnabled:true})).status,403,path);
    }
    assert.equal((await request(admin,config,"PUT",{maxConsecutiveReplies:4})).status,200);
    assert.equal((await request(admin,scope,"PUT",source)).status,200);
    const saved=(await request(admin,inbox)).data.config;
    assert.equal(saved.enabled,false);
    assert.equal(saved.externalAutoReplyEnabled,false);
    assert.equal(saved.maxConsecutiveReplies,4);
    assert.deepEqual(saved.programScope,source.scope);
    const [other]=await db.insert(knowledgeSourcesTable).values({aiBotId:id,name:"Synthetic",type:"text",
      isActive:false,status:"disabled",config:{}}).returning();
    const rag="/inbox/knowledge-sources/rag/"+other.id;
    const second=await request(admin,"/ai-bots","POST",named());
    assert.equal(second.status,201);
    const wrong=rag+"?aiBotId="+second.data.bot.id;
    assert.equal((await request(admin,wrong,"PATCH",{name:"wrong"})).status,404);
    assert.equal((await request(admin,wrong,"DELETE")).status,404);
    assert.equal((await request(admin,rag+"/reprocess?aiBotId="+id,"POST",{})).status,404);
    const right=rag+"?aiBotId="+id;
    assert.equal((await request(admin,right,"PATCH",{name:"updated"})).status,200);
    await change(true,false);
    assert.equal((await request(admin,right,"DELETE")).status,403);
    await change(true,true);
    assert.equal((await request(admin,right,"DELETE")).status,200);
    const createPipeline = async () => {
      const result=await request(admin,"/communication-pipelines","POST",{...named(),aiBotId:id});
      assert.equal(result.status,201);
      return result.data.pipeline.id;
    };
    const p1=await createPipeline(), p2=await createPipeline();
    const [line]=await db.insert(channelAccountsTable).values({provider:"direct",channel:"whatsapp",isActive:true,
      status:"active",displayName:"Synthetic",externalAccountId:randomUUID(),configEncrypted:"{}"}).returning();
    const bind=(pipeline:number)=>request(admin,"/communication-pipelines/"+pipeline+"/accounts","PUT",
      {accounts:[{channelAccountId:line.id,canReceive:true}]});
    const results=await Promise.all([bind(p1),bind(p2)]);
    assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
    await db.update(channelAccountsTable).set({isActive:false}).where(eq(channelAccountsTable.id,line.id));
    assert.equal((await bind(p1)).status,400);
    assert.equal((await request(admin,"/ai-bots/"+id,"PATCH",{isActive:false})).status >= 400,true);
  });

  await t.test("public read routers exclude hidden content and expose only GET handlers",async()=>{
    for (const router of [(await import("../src/routes/public-web")).default,(await import("../src/routes/destinations")).default]) {
      assert.ok(router.stack.length);
      for (const layer of router.stack) {
        const route = layer.route as unknown as { path:string, methods:Record<string,boolean> };
        assert.match(route.path,/^\/public\//);
        assert.deepEqual(Object.keys(route.methods),["get"]);
      }
    }
    const slug = "inactive-"+randomUUID();
    await pool.query("INSERT INTO destinations(name,slug,country,is_active) VALUES ($1,$1,$1,false)",[slug]);
    const get = (url:string) => fetch(origin+"/api/public/"+url, {redirect:"error"});
    const list = await get("destinations");
    assert.equal(list.status,200);
    assert.equal((await list.text()).includes(slug),false);
    assert.equal((await get("destinations/"+slug)).status,404);
    assert.equal((await get("web/content-links?path=invalid")).status,400);
    assert.equal((await get("web/detail-layouts/undefined-layout")).status,404);
    assert.equal((await get("web/theme")).status,200);
  });

  await t.test("audit receipts rollback with the business operation and are never written separately", async()=>{
    const { writeAuditInTransaction, writeAuditObjectInTransaction } = await import("../src/lib/transactionAudit");
    const action = "synthetic_" + randomUUID();
    await assert.rejects(db.transaction(async tx => {
      await writeAuditInTransaction(tx,staff.id,action,"student",mine.id);
      await writeAuditObjectInTransaction(tx,{userId:staff.id, action,resource:"student",resourceId:mine.id});
      throw new Error("force abort after receipt");
    }),/force abort after receipt/);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action=$1",[action])).rowCount,0);
    await db.transaction(tx => writeAuditInTransaction(tx,staff.id,action,"student",mine.id));
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE action=$1 AND user_id=$2",[action,staff.id])).rowCount,1);
  });

  await t.test("public price read model executes a bounded read without accepting invalid ids",async()=>{
    const { readPublicCatalogPrices } = await import("../src/lib/publicCatalogPriceReadModel");
    const now = new Date();
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const dialect = new PgDialect();
    let calls=0;
    const read = { execute: async (query:Parameters<typeof dialect.sqlToQuery>[0])=>{
      calls++;
      const { sql,params } = dialect.sqlToQuery(query);
      assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|DROP|MERGE|TRUNCATE)\b/i);
      assert.match(sql,/r\.status = 'VERIFIED'/);
      assert.match(sql,/i\.program_id = p\.program_id/);
      assert.match(sql,/p\.source_expires_at >=/);
      assert.equal(params.filter(value=>typeof value === "number").length,64);
      return {rows:Array.from({length:49},()=>({programId:1}))};
    }} as unknown as Pick<typeof db,"execute">;
    await readPublicCatalogPrices([0,-1,NaN],now,read);
    assert.equal(calls,0);
    const result = await readPublicCatalogPrices([1,1,...Array.from({length:90},(_,i)=>i+1)],now,read);
    assert.equal(calls,1);
    assert.equal(result.get(1)?.length,48);
    assert.equal(result.get(1)?.truncated,true);
  });

  await t.test("rollback failure discards the client, successful rollback leaves it reusable", async()=>{
    const { discardAfterRollback } = await import("../src/lib/rollbackConnection");
    const client = await pool.connect();
    let discard = true;
    try {
      await client.query("BEGIN");
      await assert.rejects(client.query("SELECT 1/0"));
      discard = await discardAfterRollback(client);
      assert.equal(discard,false);
      assert.equal((await client.query("SELECT 1 AS ok")).rows[0].ok,1);
    } finally { client.release(discard); }
    const broken = { query: async () => { throw new Error("disconnected"); } };
    assert.equal(await discardAfterRollback(broken as unknown as typeof client),true);
    assert.equal(await discardAfterRollback(null),false);
  });

  await t.test("dispatch rechecks active branch, matching student, assignment, recipient grant and agency link",async()=>{
    const { noticeContext } = await import("../src/lib/notifications/pipelineNoticeContext");
    const maker = await actor("admin"), recipient = await actor("staff");
    const key = "test_"+randomUUID().slice(0,8);
    const policy = {enabled:true,policyVersion:2,recipientType:"assignee",originTypes:["direct"],configuredById:maker.id,
      templateVersionId:1,senderAccountId:1};
    await pool.query("INSERT INTO pipeline_stages(entity_type,key,label) VALUES ('application',$1,'Synthetic')",[key]);
    const [sample] = await db.insert(applicationsTable).values({
      studentId:unassigned.id,branchId:local.id,assignedToId:recipient.id,stage:key
    }).returning();
    // Activate only for the resolver after the insert. Never enqueue or send.
    const config = (value:object) => pool.query("UPDATE pipeline_stages SET automatic_email=$2 WHERE entity_type='application' AND key=$1",[key,value]);
    await config(policy);
    const c=await pool.connect();
    const resolve = (p:object=policy) => noticeContext(c,{id:"1",entity_kind:"application",entity_id:String(sample.id),stage_key:key,
      tenant_id:null,board_id:null,channel:"email",policy:p,created_at:new Date()});
    try {
      assert.equal("code" in await resolve(),false);
      const reject = async () => assert.deepEqual(await resolve(),{code:"NOTICE_SCOPE_CHANGED"});
      await db.update(usersTable).set({permissionOverrides:{"applications.view":false}}).where(eq(usersTable.id,recipient.id));
      await reject();
      await db.update(usersTable).set({permissionOverrides:{},branchId:away.id}).where(eq(usersTable.id,recipient.id));
      await reject();
      await db.update(usersTable).set({branchId:local.id}).where(eq(usersTable.id,recipient.id));
      for (const branchId of [away.id,null]) {
        await db.update(applicationsTable).set({branchId}).where(eq(applicationsTable.id,sample.id));
        await reject();
      }
      await db.update(applicationsTable).set({branchId:local.id}).where(eq(applicationsTable.id,sample.id));
      assert.equal("code" in await resolve(),false);
      const agentPolicy = {...policy,recipientType:"agent",originTypes:["agent"]};
      await config(agentPolicy);
      await db.update(applicationsTable).set({studentId:foreign.id,agentId:first.id,branchId:away.id}).where(eq(applicationsTable.id,sample.id));
      assert.deepEqual(await resolve(agentPolicy),{code:"NOTICE_SCOPE_CHANGED"});
    } finally { c.release(); await config({enabled:false}); }
  });

  await t.test("application commands bind branch, assignee and current grants for bulk and single writes", async () => {
    const editor=await actor("admin"), other=await actor("staff"), remote=await actor("staff");
    await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,remote.id));
    const [s] = await db.insert(studentsTable).values({...person(),branchId:local.id,assignedToId:editor.id}).returning();
    const [own,peer,misplaced] = await db.insert(applicationsTable).values([
      {studentId:s.id,branchId:local.id,assignedToId:editor.id},
      {studentId:s.id,branchId:local.id,assignedToId:other.id},
      {studentId:s.id,branchId:away.id,assignedToId:editor.id},
    ]).returning();
    const grants = { "applications.view":true, "applications.edit":true, "applications.delete":true,
      "records.view_others":false, "records.view_unassigned":false };
    const set = async (changes:Record<string,boolean>) => {
      await db.update(usersTable).set({permissionOverrides:{...grants,...changes}}).where(eq(usersTable.id,editor.id));
    };
    const assign = (id:number, assignedToId:number) => request(editor,"/applications/bulk-action","POST",{ids:[id],action:"assign",assignedToId});
    const path = "/applications/"+own.id;
    await set({"applications.edit":false,"applications.delete":false});
    assert.equal((await request(editor,path,"PATCH",{notes:"blocked"})).status,403);
    assert.equal((await assign(own.id,other.id)).status,403);
    for (const action of ["delete","run_portal_automation","move"]) {
      assert.equal((await request(editor,"/applications/bulk-action","POST",{ids:[own.id],action,stage:"inquiry"})).status,403);
    }
    await set({});
    for (const row of [peer,misplaced]) {
      const url = "/applications/"+row.id;
      assert.equal((await request(editor,url,"PATCH",{notes:"blocked"})).status,404);
      assert.equal((await request(editor,url+"/origin","PATCH",{originType:"direct"})).status,404);
      assert.equal((await request(editor,url+"/notes")).status,404);
      assert.equal((await assign(row.id,editor.id)).data.updated,0);
    }
    assert.equal((await request(editor,path,"PATCH",{notes:"permitted"})).status,200);
    assert.equal((await request(editor,path+"/origin","PATCH",{originType:"direct"})).status,200);
    assert.equal((await assign(own.id,remote.id)).status,403);
    const [same] = await db.select().from(applicationsTable).where(eq(applicationsTable.id,own.id));
    assert.equal(same.assignedToId,editor.id);
    assert.equal((await request(editor,path,"PATCH",{assignedToId:remote.id,expectedUpdatedAt:same.updatedAt.toISOString()})).status,403);
    assert.equal((await assign(own.id,other.id)).data.updated,1);
    assert.equal((await request(editor,path,"PATCH",{notes:"stale"})).status,404);
    assert.equal((await db.select().from(applicationsTable).where(eq(applicationsTable.id,own.id)))[0].notes,"permitted");
  });

  await t.test("application notes need both matching records, branch, current session and active agency", async () => {
    const [own, other, otherBranch, moved, inconsistent] = await db.insert(applicationsTable).values([
      {studentId:mine.id, agentId:first.id, branchId:local.id},
      {studentId:theirs.id, agentId:second.id, branchId:local.id},
      {studentId:foreign.id, agentId:first.id, branchId:away.id},
      {studentId:theirs.id, agentId:first.id, branchId:local.id},
      {studentId:mine.id, agentId:first.id, branchId:away.id},
    ]).returning();
    const url = (id:number) => "/applications/"+id+"/notes";
    const member = await actor("agent_staff", first.id, ["applications"]);
    const create = (id:number, isInternal=false) => request(member, url(id), "POST", {content:"synthetic note",isInternal});
    assert.equal((await create(own.id)).status,201);
    assert.equal((await create(own.id,true)).status,403);
    const ok = await request(member,url(own.id));
    assert.equal(ok.status,200);
    assert.match(ok.cache ?? "",/no-store/);
    assert.equal(ok.data.length,1);
    for (const target of [other,otherBranch,moved,inconsistent]) {
      assert.equal((await request(member,url(target.id))).status,404);
      assert.equal((await create(target.id)).status,404);
    }
    assert.equal((await request(staff,url(otherBranch.id),"POST",{content:"denied"})).status,404);
    assert.equal((await request(staff,url(own.id),"POST",{content:"private",isInternal:true})).status,201);
    const visible = await request(member,url(own.id)+"?internal=true");
    assert.deepEqual(visible.data.map((n:{content:string})=>n.content),["synthetic note"]);
    await db.update(usersTable).set({permissionOverrides:{"applications.view":false}}).where(eq(usersTable.id,member.id));
    for (const target of [url(own.id), "/applications", "/applications/"+own.id]) {
      assert.equal((await request(member,target)).status,403);
    }
    assert.equal((await create(own.id)).status,403);
    const count = await pool.query("SELECT count(*)::int n FROM notes WHERE resource_type='application' AND resource_id=ANY($1::int[])",[[own.id,other.id,otherBranch.id,moved.id,inconsistent.id]]);
    assert.equal(count.rows[0].n,2);
  });
  await t.test("notification audience, staff switches and document AI follow revocation and branch changes",async()=>{
    const { visibleNotifications, scopedNotificationRecipients } = await import("../src/lib/notifications/notificationScope");
    const { currentMemberSwitches, agencyMemberSwitches } = await import("../src/lib/permissions");
    const { assertDocumentAiActorCurrent } = await import("../src/lib/documentAiRuntime");
    const user = await actor("agent_staff",first.id,["students","documents","course_finder","view_service_fee"]);
    const binding = {...user,managingAgentId:first.id,branchId:local.id,isActive:true};
    const checkAi = () => assertDocumentAiActorCurrent({user:binding} as any);
    const notice = (studentId:number) => ({event:"student.updated",data:{studentId}});
    const incoming = [mine,sub,theirs,foreign].map(s=>notice(s.id));
    assert.deepEqual(await visibleNotifications(user.id,incoming),incoming.slice(0,2));
    const mixed = [notice(mine.id), {event:"student.document_uploaded",data:{studentId:mine.id}}];
    await db.update(usersTable).set({permissionOverrides:{documents:false}}).where(eq(usersTable.id,user.id));
    for (const rows of [mixed,[...mixed].reverse()]) {
      assert.deepEqual(await visibleNotifications(user.id,rows),[mixed[0]]);
    }
    await db.update(usersTable).set({permissionOverrides:null}).where(eq(usersTable.id,user.id));
    assert.deepEqual(await visibleNotifications(user.id,mixed),mixed);
    const eligible = await scopedNotificationRecipients(notice(foreign.id), [first.owner.id,user.id]);
    assert.equal(eligible.length,0);
    await checkAi();
    assert.ok((await currentMemberSwitches(binding)).has("view_service_fee"));
    assert.equal((await request(user,"/course-finder/students")).status,200);
    await db.update(usersTable).set({permissionOverrides:{students:false,documents:false,view_service_fee:false,view_commission_amount:true}}).where(eq(usersTable.id,user.id));
    assert.equal((await request(user,"/course-finder/students")).status,403);
    assert.deepEqual(await visibleNotifications(user.id,incoming),[]);
    await assert.rejects(checkAi);
    assert.deepEqual([...(await currentMemberSwitches(binding))],["course_finder"]);
    assert.equal(agencyMemberSwitches(["students"],{students:"false"}).size,0);
    assert.equal(agencyMemberSwitches("students",{}).size,0);
    await db.update(usersTable).set({permissionOverrides:null,managingAgentId:second.id}).where(eq(usersTable.id,user.id));
    assert.equal((await currentMemberSwitches(binding)).size,0);
    await assert.rejects(checkAi);
  });
  await t.test("intake rechecks the specific grant and the non-admin cookie at commit", async()=>{
    const {lockIntakeActor,WriteAuthorityChanged} = await import("../src/lib/writeAuthority");
    const {deleteSession} = await import("../src/lib/replitAuth");
    const clerk = await actor("staff");
    const req = {user:{...clerk,branchId:local.id,managingAgentId:null,isActive:true},cookies:{sid:clerk.sid},headers:{}} as any;
    const commit = (action:"applications"|"leads"|"course_finder") => db.transaction(tx=>lockIntakeActor(tx,req,action));
    assert.equal((await commit("applications")).id, clerk.id);
    await db.update(usersTable).set({permissionOverrides:{"applications.create":false}}).where(eq(usersTable.id,clerk.id));
    await assert.rejects(commit("applications"), WriteAuthorityChanged);
    await assert.rejects(commit("course_finder"), WriteAuthorityChanged);
    assert.equal((await commit("leads")).id, clerk.id);
    await deleteSession(clerk.sid);
    await assert.rejects(commit("leads"), WriteAuthorityChanged);
  });
  await t.test("catalog seed is idempotent and leaves duplicates, disabled entries, labels and other categories intact",async()=>{
    const {seedDocumentTypes} = await import("../src/scripts/seedDocumentTypes");
    const client = await pool.connect();
    try {
      await client.query("CREATE TEMP TABLE catalog_options (category text, value text, sort_order int, is_active boolean, metadata jsonb)");
      await client.query(`INSERT INTO catalog_options VALUES
        ('other','one',1,true,null),('other','one',2,false,null),('documents','Diploma Certificate',3,false,null),
        ('documents','diploma_transcript',4,false,'{"label":"custom"}'),('documents','high_school_diploma_translation',5,false,null)`);
      const scopedPool = {connect: async()=>({query:client.query.bind(client),release:()=>{}})} as unknown as typeof pool;
      await seedDocumentTypes(scopedPool);
      const snapshot = async ()=>(await client.query("SELECT * FROM catalog_options ORDER BY category, value, sort_order")).rows;
      const before = await snapshot();
      assert.equal(before.filter(r=>r.category==="other").length,2);
      assert.equal(before.filter(r=>r.value==="diploma_certificate").length,0);
      assert.equal(before.find(r=>r.value==="Diploma Certificate").is_active,false);
      assert.equal(before.find(r=>r.value==="diploma_transcript").metadata.label,"custom");
      assert.equal(before.find(r=>r.value==="high_school_diploma_translation").metadata.label,"HS Diploma (Translation)");
      await seedDocumentTypes(scopedPool);
      assert.deepEqual(await snapshot(),before);
    } finally { client.release(true); }
  });
  await t.test("an agency cannot be saved without a branch or move away from linked records", async()=>{
    const root = await actor("super_admin");
    const url = "/agents/"+first.id;
    const readLinks = async () => (await db.select().from(agentBranchesTable)
      .where(eq(agentBranchesTable.agentId,first.id))).map(b=>b.branchId);
    assert.equal((await request(root,url,"PATCH",{branchIds:[]})).status,422);
    assert.equal((await request(root,url,"PATCH",{branchIds:[away.id]})).status,409);
    assert.deepEqual(await readLinks(),[local.id]);
    assert.equal((await request(root,"/branches/"+local.id+"/archive","POST",{})).status,409);
    assert.equal((await request(root,url,"PATCH",{branchIds:[local.id]})).status,200);
  });
  await t.test("no agency borrowing via a direct user branch when the last link is removed", async()=>{
    const isolated = await agency("agent");
    assert.deepEqual(await getAgentVisibleIds(isolated.member.id,"agent_staff"),[isolated.id]);
    await db.delete(agentBranchesTable).where(eq(agentBranchesTable.agentId,isolated.id));
    assert.deepEqual(await getAgentVisibleIds(isolated.member.id,"agent_staff"),[]);
    const { getVisibleBranchIds, resolveCreateBranchId } = await import("../src/lib/branchScope");
    assert.deepEqual(await getVisibleBranchIds(isolated.member.id,"agent_staff",{branchId:local.id,managingAgentId:isolated.id}),[]);
    assert.equal(await resolveCreateBranchId(isolated.owner.id,"agent",local.id),null);
    assert.equal(await resolveCreateBranchId(staff.id,"staff",away.id),null);
  });
  await t.test("public intake needs explicit active routing and cannot fall back to the first branch",async()=>{
    const { intakeBranch } = await import("../src/lib/branchAssignment");
    const prior=process.env.PUBLIC_INTAKE_BRANCH_ID;
    try {
      delete process.env.PUBLIC_INTAKE_BRANCH_ID;
      await assert.rejects(intakeBranch(db),{code:"BRANCH_REQUIRED"});
      process.env.PUBLIC_INTAKE_BRANCH_ID=String(away.id);
      assert.equal(await intakeBranch(db),away.id);
      assert.equal(await intakeBranch(db,first.id),local.id);
      await assert.rejects(intakeBranch(db,first.id,away.id),{code:"BRANCH_REQUIRED"});
      const [archived]=await db.insert(branchesTable).values({name:"TEST CLOSED "+randomUUID(),archivedAt:new Date()}).returning();
      process.env.PUBLIC_INTAKE_BRANCH_ID=String(archived.id);
      await assert.rejects(intakeBranch(db),{code:"BRANCH_REQUIRED"});
    } finally {
      if (prior===undefined) delete process.env.PUBLIC_INTAKE_BRANCH_ID;
      else process.env.PUBLIC_INTAKE_BRANCH_ID=prior;
    }
  });
  await t.test("student detail and notes require both the correct organisation and branch",async()=>{
    for(const who of [first.owner,first.member]){
      assert.equal((await request(who,path(mine.id))).status,200);
      assert.equal((await request(who,notePath(sub.id))).status,200);
      assert.equal((await request(who,notePath(theirs.id))).status,403);
      assert.equal((await request(who,notePath(theirs.id),"POST",{content:"blocked"})).status,403);
      assert.equal((await request(who,path(foreign.id))).status,404);
      assert.equal((await request(who,path(foreign.id),"PATCH",{firstName:"blocked"})).status,404);
    }
    assert.equal((await request(child.member,path(mine.id))).status,403);
    assert.equal((await request(manager,notePath(foreign.id)+"/"+note.id,"DELETE")).status,404);
    assert.equal((await db.select().from(notesTable).where(eq(notesTable.id,note.id))).length,1);
    assert.equal((await db.select().from(notesTable).where(eq(notesTable.resourceId,theirs.id))).length,0);
    assert.equal((await request(manager,notePath(mine.id),"POST",{content:"Only for staff",isInternal:true})).status,201);
    assert.equal((await request(manager,notePath(mine.id)+"?internal=true")).data.length,1);
    assert.deepEqual((await request(first.member,notePath(mine.id)+"?internal=true")).data,[]);
    assert.equal((await request(first.member,path(mine.id),"PATCH",{cityOfBirth:"Test City"})).status,200);
  });
  await t.test("one normal assignment covers profile, document list and file; explicit overrides remain independent", async()=>{
    const [doc] = await db.insert(documentsTable).values({
      studentId:mine.id,name:"TEST assignment",type:"other",fileData:"dGVzdA==",mimeType:"text/plain"
    }).returning();
    const profile=path(mine.id), list=profile+"/documents", file=list+"/"+doc.id+"/download";
    const override=(permissionOverrides:Record<string,boolean>)=>db.update(usersTable).set({permissionOverrides}).where(eq(usersTable.id,staff.id));
    assert.equal((await request(staff,profile)).status,200);
    const listed=await request(staff,list);
    assert.equal(listed.status,200);
    assert.ok(listed.data.some((d:{id:number})=>d.id===doc.id));
    assert.equal((await request(staff,file)).status,200);
    await override({"documents.download":false});
    assert.equal((await request(staff,profile)).status,200);
    assert.equal((await request(staff,list)).status,200);
    assert.equal((await request(staff,file)).status,403);
    assert.equal((await request(staff,"/documents/"+doc.id)).data.fileData,undefined);
    await override({"documents.view":false});
    assert.equal((await request(staff,profile)).status,200);
    assert.equal((await request(staff,list)).status,403);
    assert.equal((await request(staff,file)).status,403);
    await override({"students.view":false,"documents.view":true,"documents.download":true});
    assert.equal((await request(staff,profile)).status,403);
    assert.equal((await request(staff,profile+"/photo")).status,403);
    assert.equal((await request(staff,list)).status,200);
    assert.equal((await request(staff,file)).status,200);
    assert.equal((await request(staff,path(foreign.id)+"/documents")).status,404);
    await override({});
  });
  await t.test("an avatar locator never grants file access, even with a previously issued signature", async()=>{
    const {recomputeStudentPhoto,studentThumbnailPath}=await import("../src/lib/studentPhoto");
    const {buildSignedStudentPhotoPath}=await import("@workspace/portal-adapters");
    const base=path(mine.id)+"/photo",thumb=base+"/thumbnail";
    assert.equal(studentThumbnailPath(mine.id),"/api"+thumb);
    const [photo]=await db.insert(documentsTable).values({studentId:mine.id,name:"TEST PHOTO",type:"photo",
      fileData:"dGVzdA==",mimeType:"image/jpeg"}).returning();
    const previous=process.env.ASSET_URL_SIGNING_SECRET;
    try {
      await db.transaction(tx=>recomputeStudentPhoto(mine.id,tx,true));
      const [profile]=await db.select().from(studentsTable).where(eq(studentsTable.id,mine.id));
      assert.equal(profile.hasPhoto,true);
      assert.equal(profile.photoUrl,"/api"+base);
      assert.equal((await request(staff,base)).status,200);
      assert.equal((await request(staff,thumb)).status,200);
      assert.equal((await request(staff,base.replace("/photo","tail/photo"))).status,404);
      process.env.ASSET_URL_SIGNING_SECRET=randomUUID();
      const legacy=buildSignedStudentPhotoPath(mine.id)!;
      assert.ok(legacy);
      const legacyThumb=legacy.replace("/photo?", "/photo/thumbnail?")+"&fallback=source";
      for (const link of [legacy,legacyThumb]) {
        const anon=await fetch(origin+link,{redirect:"manual"});
        assert.equal(anon.status,401);
        assert.equal(anon.headers.get("location"),null);
        assert.equal((await request(second.owner,link.slice(4))).status,403);
      }
      await db.update(usersTable).set({permissionOverrides:{"documents.download":false}}).where(eq(usersTable.id,staff.id));
      assert.equal((await request(staff,path(mine.id))).status,200);
      for(const link of [base,thumb,legacy.slice(4),legacyThumb.slice(4)]) assert.equal((await request(staff,link)).status,403);
      await db.update(usersTable).set({permissionOverrides:{}}).where(eq(usersTable.id,staff.id));
      const [remote]=await db.insert(applicationsTable).values({studentId:mine.id,agentId:first.id,branchId:away.id,assignedToId:staff.id}).returning();
      await db.update(documentsTable).set({applicationId:remote.id}).where(eq(documentsTable.id,photo.id));
      await db.transaction(tx=>recomputeStudentPhoto(mine.id,tx,true));
      assert.equal((await db.select().from(studentsTable).where(eq(studentsTable.id,mine.id)))[0].hasPhoto,false);
      for(const link of [base,thumb]) assert.equal((await request(staff,link)).status,404);
    } finally {
      if(previous===undefined)delete process.env.ASSET_URL_SIGNING_SECRET;else process.env.ASSET_URL_SIGNING_SECRET=previous;
      await db.update(usersTable).set({permissionOverrides:{}}).where(eq(usersTable.id,staff.id));
      await db.delete(documentsTable).where(eq(documentsTable.id,photo.id));
      await recomputeStudentPhoto(mine.id);
    }
  });
  await t.test("an application file is checked against its own branch as well as the assigned student", async()=>{
    const [remote,localApp]=await db.insert(applicationsTable).values([away,local].map(branch=>({
      branchId:branch.id,studentId:mine.id,agentId:first.id,assignedToId:staff.id
    }))).returning();
    const [remoteDoc,localDoc]=await db.insert(documentsTable).values([remote,localApp].map(app=>({
      studentId:mine.id,applicationId:app.id,name:"TEST branch",type:"other",fileData:"dGVzdA==",mimeType:"text/plain"
    }))).returning();
    const clerk=await actor("agent_staff",first.id,["documents"]);
    for (const viewer of [staff,clerk]) {
      const listed = await request(viewer,path(mine.id)+"/documents");
      assert.equal(listed.status,200);
      assert.ok(listed.data.some((row:{id:number})=>row.id===localDoc.id));
      assert.ok(!listed.data.some((row:{id:number})=>row.id===remoteDoc.id));
      assert.equal((await request(viewer,"/documents/"+localDoc.id+"/download")).status,200);
      assert.equal((await request(viewer,"/documents/"+remoteDoc.id+"/download")).status,404);
      assert.equal((await request(viewer,path(mine.id)+"/documents/"+remoteDoc.id+"/download")).status,404);
      assert.equal((await request(viewer,"/applications/"+remote.id+"/stage-documents")).status,403);
    }
    const audit=await pool.query("SELECT resource_id,changes FROM audit_logs WHERE action='authorize_document_access' AND resource_id=ANY($1::int[])",[[localDoc.id,remoteDoc.id]]);
    assert.equal(audit.rows.length,2);
    for(const row of audit.rows) {
      assert.equal(row.resource_id,localDoc.id);
      assert.deepEqual(JSON.parse(row.changes),{branchId:local.id,mode:"file"});
    }
  });
  await t.test("agency documents remain within both the organisation and the visible branches",async()=>{
    const clerk=await actor("agent_staff",first.id,["documents"]);
    const [otherBranch,otherAgency]=await db.insert(documentsTable).values([foreign,theirs].map(s=>({
      studentId:s.id,name:"TEST scope",type:"other",fileData:"dGVzdA==",mimeType:"text/plain"
    }))).returning();
    assert.equal((await request(clerk,path(mine.id))).status,403);
    assert.equal((await request(clerk,path(mine.id)+"/documents")).status,200);
    const docs=await request(clerk,"/documents");
    assert.equal(docs.status,200);
    assert.ok(docs.data.some((d:{studentId:number})=>d.studentId===mine.id));
    for(const [record,status] of [[otherBranch,404],[otherAgency,403]] as const) {
      assert.ok(!docs.data.some((d:{id:number})=>d.id===record.id));
      assert.deepEqual((await request(clerk,"/documents?studentId="+record.studentId)).data,[]);
      assert.equal((await request(clerk,"/documents/"+record.id)).status,status);
      assert.equal((await request(clerk,"/documents/"+record.id+"/download")).status,status);
    }
    await db.update(usersTable).set({agentStaffPermissions:[]}).where(eq(usersTable.id,clerk.id));
    assert.equal((await request(clerk,path(mine.id)+"/documents")).status,403);
  });
  await t.test("independent assignment and edit grants, including revocation while logged in",async()=>{
    await db.update(usersTable).set({permissionOverrides:{"records.view_unassigned":false,"records.view_others":true,
      "students.edit":false}}).where(eq(usersTable.id,staff.id));
    assert.equal((await request(staff,path(mine.id))).status,200);
    assert.equal((await request(staff,path(unassigned.id))).status,403);
    assert.equal((await request(staff,path(mine.id),"PATCH",{firstName:"denied"})).status,403);
    assert.equal((await request(staff,path(mine.id),"DELETE")).status,403);
    await db.update(usersTable).set({permissionOverrides:{"students.view":false}}).where(eq(usersTable.id,staff.id));
    assert.equal((await request(staff,path(mine.id))).status,403);
    assert.equal((await request(staff,"/students")).status,403);
    const [saved]=await db.select().from(studentsTable).where(eq(studentsTable.id,mine.id));
    assert.equal(saved.deletedAt,null);
    assert.equal(saved.firstName,mine.firstName);
  });
  await t.test("removing a sub-agency changes the audience immediately",async()=>{
    assert.ok((await getAgentVisibleIds(first.owner.id,"agent")).includes(child.id));
    assert.ok((await getAgentNotificationRecipientIds(child.id)).includes(first.member.id));
    await db.update(agentsTable).set({parentAgentId:second.id}).where(eq(agentsTable.id,child.id));
    assert.deepEqual(await getAgentVisibleIds(first.owner.id,"agent"),[first.id]);
    const recipients=await getAgentNotificationRecipientIds(child.id);
    assert.ok(!recipients.includes(first.member.id) && recipients.includes(second.member.id));
    assert.equal((await request(first.member,path(sub.id))).status,403);
    assert.equal((await request(second.owner,path(sub.id))).status,200);
    await db.update(usersTable).set({permissionOverrides:{applications:false}}).where(eq(usersTable.id,second.member.id));
    assert.ok(!(await getAgentNotificationRecipientIds(child.id)).includes(second.member.id));
    await db.update(agentsTable).set({status:"suspended"}).where(eq(agentsTable.id,second.id));
    assert.deepEqual(await getAgentVisibleIds(child.owner.id,"sub_agent"),[]);
    assert.deepEqual(await getAgentNotificationRecipientIds(child.id),[]);
    assert.equal((await request(child.member,path(sub.id))).status,403);
    await db.update(agentsTable).set({status:"active"}).where(eq(agentsTable.id,second.id));
    await db.update(agentsTable).set({parentAgentId:first.id}).where(eq(agentsTable.id,child.id));
  });
  await t.test("one reporting switch, with only each party's financial fields",async()=>{
    await db.insert(commissionsTable).values([
      {agentId:first.id,subAgentId:child.id,agentCommissionAmount:"900",status:"confirmed",currency:"USD"},
      {agentId:first.id,studentId:foreign.id,agentCommissionAmount:"800",status:"confirmed",currency:"USD"},
      {studentId:sub.id,agentId:first.id,subAgentId:child.id,universityCommissionAmount:"600",agentCommissionAmount:"110",
        subAgentCommissionAmount:"10",staffCommissionAmount:"40",status:"confirmed",currency:"USD"},
      {studentId:theirs.id,agentId:second.id,agentCommissionAmount:"980",status:"confirmed",currency:"EUR"},
    ]);
    await db.insert(serviceFeesTable).values([{agentId:first.id,totalAmount:"900",financeStatus:"confirmed"},
      {studentId:mine.id,agentId:first.id,totalAmount:"45",financeStatus:"confirmed"},
      {studentId:theirs.id,agentId:second.id,totalAmount:"500"},{studentId:sub.id,agentId:child.id,totalAmount:"12",financeStatus:"confirmed"}]);
    for (const who of [first.owner,first.member,child.member]) {
      const result=await request(who,"/agent/commissions");
      assert.equal(result.status,200);
      assert.equal(result.cache,"private, no-store");
      assert.equal(result.data.meta.total,1);
      const row=result.data.data[0];
      const isChild=who===child.member;
      assert.equal(Number(row[isChild?"subAgentCommissionAmount":"agentCommissionAmount"]),isChild?10:110);
      for(const key of ["universityCommissionAmount","staffCommissionAmount","universityCollected",
        isChild?"agentCommissionAmount":"subAgentCommissionAmount",isChild?"agentPaid":"subAgentPaid"]) {
        assert.equal(key in row,false,key);
      }
      const fees=await request(who,"/agent/service-fees");
      assert.equal(fees.status,200);
      assert.equal(fees.data.meta.total,1);
      assert.equal(Number(fees.data.data[0].totalAmount),isChild?12:45);
      assert.equal("agentId" in fees.data.data[0],false);
      const summary=await request(who,"/agent/finance-summary");
      assert.equal(summary.data.serviceFees.byCurrency.USD.confirmed,isChild?12:45);
    }
    await db.update(usersTable).set({permissionOverrides:{commissions:false}}).where(eq(usersTable.id,first.member.id));
    for(const name of ["finance-summary","commissions","service-fees"]) {
      assert.equal((await request(first.member,"/agent/"+name)).status,403);
    }
    const overview=await request(first.member,"/stats/overview");
    assert.equal(overview.status,200);
    assert.equal("monthlyRevenueByCurrency" in overview.data,false);
  });
  await t.test("only direct super admins can reverse an installment, once and with atomic audit evidence", async () => {
    const root = await actor("super_admin"), admin = await actor("admin"), book = await actor("accountant");
    const [student] = await db.insert(studentsTable).values({ ...person(), branchId:local.id }).returning();
    const [fee] = await db.insert(serviceFeesTable).values({
      studentId:student.id, totalAmount:"100.01", firstInstallmentAmount:"50.01", secondInstallmentAmount:"50.00",
      firstInstallmentPaidAt:new Date("2026-01-01T00:00:00Z"), secondInstallmentPaidAt:new Date("2026-02-01T00:00:00Z"),
      status:"paid", currency:"USD", season:"2095",
    }).returning();
    const path = "/service-fees/" + fee.id, url = path + "/reverse-installment";
    const data = { reason:"Duplicate payment", installment:1, expectedUpdatedAt:fee.updatedAt.toISOString() };
    const getFee = async () => (await db.select().from(serviceFeesTable).where(eq(serviceFeesTable.id, fee.id)))[0];
    const reverse = () => request(root, url, "POST", data);
    for (const who of [book, admin]) assert.equal((await request(who, url, "POST", data)).status, 403);
    for (const who of [root, book]) {
      for (const firstInstallmentPaidAt of [null, "", "2026-03-01"]) {
        assert.equal((await request(who, path, "PATCH", { firstInstallmentPaidAt })).status, 409);
      }
      assert.equal((await request(who, path, "PATCH", { totalAmount:80 })).status, 409);
      assert.equal((await request(who, path, "DELETE")).status, 409);
      assert.equal((await request(who, "/service-fees/bulk-delete", "POST", { ids:[fee.id] })).status, 409);
    }
    for (const invalid of [{reason:" "}, {installment:3}, {totalAmount:10}, {expectedUpdatedAt:"old"}]) {
      assert.equal((await request(root, url, "POST", { ...data, ...invalid })).status, 400);
    }
    // Only this synthetic record in this disposable database can trigger the failure.
    const name = "reject_test_reversal_" + fee.id;
    await pool.query("CREATE FUNCTION " + name + "() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$");
    try {
      await pool.query("CREATE TRIGGER " + name + " BEFORE INSERT ON audit_logs FOR EACH ROW WHEN " +
        "(NEW.action='reverse_service_fee_installment' AND NEW.resource_id=" + fee.id + ") EXECUTE FUNCTION " + name + "()");
      assert.equal((await reverse()).status, 500);
      assert.deepEqual(await getFee(), fee);
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS " + name + " ON audit_logs");
      await pool.query("DROP FUNCTION " + name + "()");
    }
    const pair = await Promise.all([reverse(), reverse()]);
    assert.deepEqual(pair.map(result => result.status).sort(), [200,409]);
    const row = await getFee();
    assert.equal(row.firstInstallmentPaidAt, null);
    assert.deepEqual(row.secondInstallmentPaidAt, fee.secondInstallmentPaidAt);
    assert.equal(row.totalAmount, fee.totalAmount);
    assert.equal(row.status, "partial");
    const audit = await pool.query("SELECT user_id,changes FROM audit_logs WHERE action='reverse_service_fee_installment' AND resource_id=$1", [fee.id]);
    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0].user_id, root.id);
    const changes = JSON.parse(audit.rows[0].changes);
    assert.equal(changes.reason, data.reason);
    assert.equal(changes.amount, "50.01");
    assert.equal(changes.previousPaidAt, fee.firstInstallmentPaidAt!.toISOString());
    assert.equal((await request(root, url, "POST", { ...data, installment:2 })).status, 409);
    assert.equal((await request(root, url, "POST", { ...data, installment:2, expectedUpdatedAt:row.updatedAt.toISOString() })).status, 200);
    assert.equal((await getFee()).status, "pending");
    for (const invalid of [{firstInstallmentAmount:90}, {firstInstallmentPaidAt:"2026-02-30"}, {totalAmount:"-1"}, {financeStatus:"random"}]) {
      assert.equal((await request(book, path, "PATCH", invalid)).status, 400);
    }
    assert.equal((await request(book, path, "PATCH", {totalAmount:"99.99"})).status, 200);
    assert.equal((await request(book, path, "PATCH", {firstInstallmentPaidAt:"2026-01-01"})).status, 200);
    assert.equal((await reverse()).status, 409);
  });

  await t.test("finance reads, receipts and corrections require a current unambiguous branch",async()=>{
    const { financialTransactionsTable, invoicesTable } = await import("@workspace/db");
    const { canAccessGenericObject } = await import("../src/lib/objectAuthz");
    const root = await actor("super_admin"), admin = await actor("admin"), book = await actor("accountant");
    // A finance grant permits the action, never another branch. Reuse the same admin session.
    assert.equal((await request(admin, "/commissions")).status, 403);
    await db.update(usersTable).set({permissionOverrides:{"finance.commissions_view":true}})
      .where(eq(usersTable.id,admin.id));
    const season = "2097";
    const name = "TEST-FIN-"+randomUUID();
    const [here, there, missing] = await db.insert(studentsTable).values([
      {...person(),branchId:local.id}, {...person(),branchId:away.id}, {...person(),branchId:null},
    ]).returning();
    const [conflict] = await db.insert(applicationsTable).values({studentId:here.id,branchId:away.id}).returning();
    const base = {universityName:name, currency:"USD", season, status:"confirmed", confirmedAt:new Date()};
    const rows = await db.insert(commissionsTable).values([
      {...base,universityCommissionAmount:"900",studentName:"ORPHAN"},
      {...base,universityCommissionAmount:"800",studentName:"AWAY",studentId:there.id},
      {...base,universityCommissionAmount:"700",studentName:"UNASSIGNED",studentId:missing.id},
      {...base,universityCommissionAmount:"600",studentName:"INCONSISTENT",studentId:here.id,applicationId:conflict.id},
      {...base,universityCommissionAmount:"100",studentName:"VISIBLE",studentId:here.id},
    ]).returning();
    const [orphan, foreignRow, , , visible] = rows;
    const [fee] = await db.insert(serviceFeesTable).values([
      {season,totalAmount:"200",financeStatus:"confirmed"},{season,totalAmount:"100",studentId:here.id,financeStatus:"confirmed"},
    ]).returning();
    const [invoice] = await db.insert(invoicesTable).values({studentId:there.id,invoiceNumber:randomUUID(),amount:"60"}).returning();
    const key = "uploads/"+randomUUID();
    const [receipt] = await db.insert(financialTransactionsTable).values({
      amount:"1",currency:"USD",type:"collection",commissionId:foreignRow.id,fileUrl:"/objects/"+key,
    }).returning();
    const list = "/commissions?season="+season;
    for (const viewer of [book, admin]) {
      const result = await request(viewer,list);
      assert.equal(result.status,200,viewer.role);
      assert.equal(result.data.meta.total,1,viewer.role);
      assert.deepEqual(result.data.data.map((c:{id:number})=>c.id),[visible.id]);
      for (const row of rows.slice(0,4)) assert.equal((await request(viewer,"/commissions/"+row.id)).status,404);
      assert.equal((await request(viewer,"/service-fees?season="+season)).data.summary.totalServiceFees,100);
      assert.equal((await request(viewer,"/financial-transactions?commissionId="+foreignRow.id)).data.meta.total,0);
      assert.equal((await request(viewer,"/invoices?studentId="+there.id)).data.meta.total,0);
      assert.equal((await request(viewer,"/finance/student-applications/"+there.id)).status,404);
      assert.equal(await canAccessGenericObject(viewer,key),false);
    }
    assert.equal((await request(root,list)).data.meta.total,5);
    assert.equal(await canAccessGenericObject(root,key),true);
    assert.equal((await request(admin,"/commissions/"+visible.id,"PATCH",{notes:"read only"})).status,403);
    const confirmed = await request(book,"/commissions/"+visible.id,"PATCH",{notes:"within scope",status:"confirmed"});
    assert.equal(confirmed.status,200);
    assert.equal(confirmed.data.confirmedAt,visible.confirmedAt?.toISOString());
    for (const route of ["university-receivables","agent-payables","staff-payables","university-breakdown","summary"]) {
      const view = await request(book,"/finance/"+route+"?season="+season);
      assert.equal(view.status,200,route);
      assert.doesNotMatch(JSON.stringify(view.data),/ORPHAN|AWAY|UNASSIGNED|INCONSISTENT/);
    }
    assert.equal((await request(root,"/commissions/"+orphan.id,"PATCH",{notes:"central review"})).status,200);
    assert.equal((await request(book,"/commissions/"+orphan.id,"PATCH",{studentId:here.id})).status,404);
    assert.equal((await request(book,"/commissions/"+visible.id,"PATCH",{studentId:there.id})).status,403);
    assert.equal((await request(book,"/commissions","POST",{universityName:name})).status,403);
    assert.equal((await request(book,"/invoices/"+invoice.id,"PATCH",{notes:"not allowed"})).status,404);
    assert.equal((await request(book,"/service-fees/"+fee.id,"PATCH",{notes:"not allowed"})).status,404);
    assert.equal((await request(book,"/financial-transactions/"+receipt.id,"DELETE")).status,404);
    assert.equal((await request(book,"/commissions/bulk-delete","POST",{ids:[visible.id,orphan.id]})).status,404);
    assert.equal((await request(book,"/commissions/"+visible.id)).status,200);

    const XLSX = await import("xlsx");
    const exported = await fetch(origin+"/api/finance/export/commissions?season="+season,
      {headers:{cookie:"sid="+book.sid},redirect:"error"});
    assert.equal(exported.status,200);
    const wb = XLSX.read(Buffer.from(await exported.arrayBuffer()),{type:"buffer"});
    const sheet = XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
    assert.match(sheet,/VISIBLE/);
    assert.doesNotMatch(sheet,/ORPHAN|AWAY|UNASSIGNED|INCONSISTENT/);

    const payload = {universityName:name,currency:"USD",amount:25,transactionDate:"2026-12-12",season};
    const collect = (amount:number, token:string)=>request(book,"/finance/university-collection","POST",{...payload,amount},token);
    assert.equal((await collect(101,randomUUID())).status,400);
    const token = randomUUID();
    const payment = await collect(25,token);
    assert.equal(payment.status,201);
    assert.deepEqual(payment.data.distributed.map((d:{commissionId:number})=>d.commissionId),[visible.id]);
    assert.equal((await collect(25,token)).data.replayed,true);
    const ownKey = "uploads/"+randomUUID();
    await db.update(financialTransactionsTable).set({fileUrl:"/objects/"+ownKey})
      .where(eq(financialTransactionsTable.commissionId,visible.id));
    assert.equal(await canAccessGenericObject(book,ownKey),true);
    await db.update(studentsTable).set({branchId:away.id}).where(eq(studentsTable.id,here.id));
    assert.equal((await collect(25,token)).status,403);
    assert.equal(await canAccessGenericObject(book,ownKey),false);
    assert.equal((await request(book,list)).data.meta.total,0);
    const unchanged = await db.select().from(commissionsTable).where(eq(commissionsTable.id,visible.id));
    assert.equal(Number(unchanged[0].universityCollected),25);
    assert.equal((await request(root,list)).data.meta.total,5);
  });
  await t.test("signed records require a matching subject, a current grant and a valid signing session",async()=>{
    const [template]=await db.insert(contractTemplatesTable).values({name:randomUUID(),entityType:"company",
      language:"en",bodyHtml:"<p>TEST ONLY</p>",isActive:true}).returning();
    const binding={templateId:template.id,agentId:first.id,subjectType:"agent",subjectId:first.id,signerEmail:person().email};
    const [session]=await db.insert(signingSessionsTable).values({...binding,tokenHash:randomUUID(),mode:"admin_driven",
      status:"signed",expiresAt:new Date(Date.now()+60000)}).returning();
    const [contract]=await db.insert(signedContractsTable).values({...binding,signingSessionId:session.id,signedAt:new Date()}).returning();
    const file="/contracts/signed/"+contract.id+"/pdf";
    assert.equal((await request(manager,file)).status,202);
    assert.equal((await request(first.member,file)).status,403);
    await db.update(usersTable).set({permissionOverrides:{"contracts.view":false}}).where(eq(usersTable.id,manager.id));
    assert.equal((await request(manager,file)).status,403);
    await db.update(usersTable).set({permissionOverrides:{}}).where(eq(usersTable.id,manager.id));
    await db.update(signingSessionsTable).set({subjectId:second.id}).where(eq(signingSessionsTable.id,session.id));
    await db.update(signedContractsTable).set({subjectId:second.id}).where(eq(signedContractsTable.id,contract.id));
    assert.equal((await request(manager,file)).status,403);
    await db.update(signingSessionsTable).set({subjectId:first.id,revokedAt:new Date()}).where(eq(signingSessionsTable.id,session.id));
    await db.update(signedContractsTable).set({subjectId:first.id}).where(eq(signedContractsTable.id,contract.id));
    assert.equal((await request(manager,file)).status,403);
  });
  await t.test("a retained assignment loses effect on a branch mismatch without deleting the relationship", async () => {
    const { getAgencyMemberAgentIds, getAgencyStaffWithLegacy, resolveAgencyPlatformAssignee } = await import("../src/lib/agencyStaff");
    const holder = await actor("staff"), root = await actor("super_admin"), sample = await agency("agent");
    const [student] = await db.insert(studentsTable).values({ ...person(), branchId: local.id,
      agentId: sample.id, assignedToId: manager.id }).returning();
    const [file] = await db.insert(documentsTable).values({ studentId: student.id, name: "TEST SCOPE",
      type: "other", fileData: "dGVzdA==", mimeType: "text/plain" }).returning();
    const url = "/agents/" + sample.id;
    assert.equal((await request(root, url, "PATCH", { assignedStaffId: holder.id })).status, 200);
    const read = () => db.select().from(agencyAssignedStaffTable).where(eq(agencyAssignedStaffTable.agentId, sample.id));
    const initial = await read();
    assert.deepEqual(initial.map(row => row.userId), [holder.id]);
    assert.deepEqual(await getAgencyMemberAgentIds(holder.id), [sample.id]);
    assert.equal(await resolveAgencyPlatformAssignee(sample.id), holder.id);
    assert.equal((await request(holder, path(student.id))).status, 200);
    const contacts = async () => {
      const result = await request(sample.owner, "/agent/staff-contacts");
      assert.equal(result.status, 200);
      return result.data.data.map((item: {id: number}) => item.id);
    };
    assert.ok((await contacts()).includes(holder.id));
    // Reproduce an older record in the disposable database only.
    await db.update(agentBranchesTable).set({ branchId: away.id }).where(eq(agentBranchesTable.agentId, sample.id));
    assert.deepEqual(await getAgencyMemberAgentIds(holder.id), []);
    assert.deepEqual(await getAgencyStaffWithLegacy(sample.id, holder.id), []);
    assert.equal(await resolveAgencyPlatformAssignee(sample.id), null);
    assert.equal((await request(holder, path(student.id))).status, 403);
    assert.equal((await request(holder, "/documents/" + file.id)).status, 403);
    assert.ok(!(await contacts()).includes(holder.id));
    assert.equal((await request(sample.owner, "/agent/conversations", "POST", { staffUserId: holder.id })).status, 403);
    assert.equal((await request(holder, "/conversations", "POST", { participantIds: [sample.owner.id] })).status, 403);
    assert.deepEqual(await read(), initial);
    const [preserved] = await db.select().from(agentsTable).where(eq(agentsTable.id, sample.id));
    assert.equal(preserved.assignedStaffId, holder.id);
  });
  await t.test("profile, bulk and staff card assignment enforce the same branch and roll back invalid writes", async () => {
    const root = await actor("super_admin"), holder = await actor("staff");
    const ok = await agency("agent"), remote = await agency("agent");
    await db.update(agentBranchesTable).set({ branchId: away.id }).where(eq(agentBranchesTable.agentId, remote.id));
    const read = async (id: number) => (await db.select().from(agencyAssignedStaffTable)
      .where(eq(agencyAssignedStaffTable.agentId, id))).map(s => s.userId);
    assert.equal((await request(root, "/agents/" + remote.id, "PATCH",
      { assignedStaff: [{ userId: holder.id }], firstName: "REJECTED" })).status, 403);
    assert.equal((await db.select().from(agentsTable).where(eq(agentsTable.id, remote.id)))[0].firstName, "Test");
    assert.equal((await request(root, "/agents/bulk-assign", "POST", {ids:[ok.id, remote.id], assignedStaffId: holder.id})).status, 403);
    assert.deepEqual(await read(ok.id), []);
    const card = "/staff-cards/" + holder.id + "/assigned-agents";
    assert.equal((await request(root, card, "POST", { agentId: remote.id })).status, 403);
    assert.deepEqual(await read(remote.id), []);
    assert.equal((await request(root, card, "POST", { agentId: ok.id })).status, 200);
    assert.deepEqual(await read(ok.id), [holder.id]);
    assert.equal((await request(root, card + "/" + ok.id, "DELETE")).status, 204);
    assert.equal((await request(root, "/agents/bulk-assign", "POST", {ids:[ok.id], assignedStaffId: holder.id})).status, 200);
    assert.equal((await request(root, "/agents/bulk-assign", "POST", {ids:[ok.id], assignedStaffId: "invalid"})).status, 400);
    assert.deepEqual(await read(ok.id), [holder.id]);
  });
  await t.test("branch-scoped agency review, files, permission revocation and reassignment", async () => {
    const reviewer = await actor("manager"), root = await actor("super_admin"), holder = await actor("staff");
    const [template] = await db.insert(contractTemplatesTable).values({ name: randomUUID(), entityType: "individual",
      language: "en", bodyHtml: "<p>TEST ONLY</p>", isActive: true }).returning();
    const prefix = randomUUID();
    const sample = await agency("agent");
    await db.update(agentsTable).set({ status:"provisional", accessTier:"provisional" }).where(eq(agentsTable.id, sample.id));
    const [own, other] = await db.insert(agentApplicationsTable).values([local, away].map((b, i) => ({
      ...person(), referenceCode: prefix + i, accessTokenHash: randomUUID(), entityType:"individual",
      contractTemplateId: template.id, contractDataHash: randomUUID(), preferredLanguage:"en", consentedAt:new Date(),
      branchId:b.id, representativeIdFileKey:randomUUID(),
      ...(i ? {} : { provisionalAgentId: sample.id, provisionalUserId: sample.owner.id }),
    }))).returning();
    const base = "/agent-applications/", url = base + own.id, foreignUrl = base + other.id;
    const list = await request(reviewer,"/agent-applications?search=" + prefix);
    assert.equal(list.status, 200);
    assert.equal(list.data.pagination.total, 1);
    assert.deepEqual(list.data.data.map((r:{id:number}) => r.id), [own.id]);
    const detail = await request(reviewer, url);
    assert.equal(detail.status, 200);
    for (const k of ["accessTokenHash","idempotencyKeyHash","consentIpHash","contractDataHash","documentMetadata"])
      assert.ok(!(k in detail.data.data));
    assert.equal(detail.data.data.representativeIdFileKey, true);
    assert.equal((await request(reviewer, foreignUrl)).status, 404);
    assert.equal((await request(reviewer, foreignUrl + "/documents/representative-id")).status, 404);
    assert.equal((await request(reviewer, foreignUrl + "/review","PATCH",{status:"under_review"})).status, 403);
    assert.equal((await request(reviewer, url + "/assignment","PATCH",{branchId:null,assignedStaffId:null})).status, 422);
    assert.equal((await request(reviewer, url + "/assignment","PATCH",{branchId:away.id,assignedStaffId:null})).status, 403);
    assert.equal((await request(reviewer, url + "/assignment","PATCH",{branchId:local.id,assignedStaffId:holder.id})).status, 200);
    assert.equal((await request(root, url + "/review","PATCH",{status:"under_review",branchId:away.id,assignedStaffId:holder.id})).status, 403);
    const links = async () => (await db.select().from(agentBranchesTable).where(eq(agentBranchesTable.agentId,sample.id))).map(a => a.branchId);
    assert.deepEqual(await links(), [local.id]);
    assert.equal((await request(reviewer,url)).data.data.assignedStaffId, holder.id);
    await db.update(usersTable).set({permissionOverrides:{"agents.edit":false}}).where(eq(usersTable.id,reviewer.id));
    assert.equal((await request(reviewer, url + "/assignment","PATCH",{branchId:local.id,assignedStaffId:null})).status, 403);
    assert.equal((await request(root, url + "/assignment","PATCH",{branchId:away.id,assignedStaffId:null})).status, 200);
    assert.deepEqual(await links(), [away.id]);
    assert.equal((await request(reviewer, url)).status, 404);
  });
  await t.test("same-role agency and branch transfers invalidate the prior session",async()=>{
    assert.equal((await request(first.member,path(mine.id))).status,200);
    await db.update(usersTable).set({managingAgentId:second.id}).where(eq(usersTable.id,first.member.id));
    assert.equal(await getSession(first.member.sid),null);
    assert.equal((await request(first.member,path(theirs.id))).status,401);
    await db.update(usersTable).set({branchId:away.id}).where(eq(usersTable.id,manager.id));
    assert.equal(await getSession(manager.sid),null);
    assert.equal((await request(manager,path(foreign.id))).status,401);
  });
  await t.test("identity hints expose references only and malformed channel claims never confirm an owner", async () => {
    const { channelAccountsTable, leadsTable } = await import("@workspace/db");
    const { signedWhatsAppSender, resolveIdentity, verifiedOwner } = await import("../src/lib/inbox/identityResolver");
    const channel = randomUUID(), phone = "+14155550197";
    const [line] = await db.insert(channelAccountsTable).values({displayName:"Test sender", provider:"direct",
      channel:"whatsapp", externalAccountId:channel, status:"active", isActive:true}).returning();
    const [student] = await db.insert(studentsTable).values({...person(), phoneE164:phone, branchId:local.id}).returning();
    const target = { type:"student" as const, id:student.id };
    const proof = signedWhatsAppSender("direct", line.id, channel, phone, phone);
    assert.ok(proof);
    assert.equal(signedWhatsAppSender("direct", -1, channel, phone, phone), undefined);
    const check = (candidate: typeof proof) => db.transaction(tx => verifiedOwner(tx, candidate!, target));
    assert.deepEqual(await resolveIdentity({phone}), {outcome:"strong", candidates:[target]});
    assert.equal(await check(proof), true);
    assert.equal(await check({...proof, externalId:"not-the-sender"}), false);
    assert.equal(await check({...proof, receivingId:randomUUID()}), false);
    const [lead] = await db.insert(leadsTable).values({...person(), phoneE164:phone, branchId:away.id}).returning();
    assert.equal(await check(proof), false);
    assert.deepEqual((await resolveIdentity({phone})).candidates, [{type:"lead", id:lead.id},target]);
    await db.update(leadsTable).set({deletedAt:new Date()}).where(eq(leadsTable.id,lead.id));
    assert.equal(await check(proof), true);
    await db.update(channelAccountsTable).set({isActive:false}).where(eq(channelAccountsTable.id,line.id));
    assert.equal(await check(proof), false);
  });
  await t.test("catalogue keys and literal visibility also protect published university and programme links", async tPolicy => {
    const {settingsTable, universitiesTable, programsTable, websitePagesTable, websitePageVersionsTable} = await import("@workspace/db");
    const {getPublicCatalogPolicy,clearPublicCatalogPolicyCache} = await import("../src/lib/publicCatalogQueryPolicy");
    const {publicCatalogPolicyCacheKey} = await import("../src/lib/publicCatalogPolicy");
    const {readContentNetworkNodes} = await import("../src/lib/publicContentNetwork");
    const country = "School test " + randomUUID();
    const values = {publicCatalogAllowedCountries:[country], publicCatalogAllowedUniversityTypes:["Type_%"],
      publicCatalogCountryRules:{}};
    const [previous] = await db.select().from(settingsTable).limit(1);
    const [changed] = previous
      ? await db.update(settingsTable).set(values).where(eq(settingsTable.id, previous.id)).returning()
      : await db.insert(settingsTable).values(values).returning();
    tPolicy.after(async () => {
      if (previous) await db.update(settingsTable).set({
        publicCatalogAllowedCountries:previous.publicCatalogAllowedCountries,
        publicCatalogAllowedUniversityTypes:previous.publicCatalogAllowedUniversityTypes,
        publicCatalogCountryRules:previous.publicCatalogCountryRules,
      }).where(eq(settingsTable.id, changed.id));
      else await db.delete(settingsTable).where(eq(settingsTable.id, changed.id));
      clearPublicCatalogPolicyCache();
    });
    clearPublicCatalogPolicyCache();
    const policy = await getPublicCatalogPolicy();
    assert.notEqual(publicCatalogPolicyCacheKey({...policy, allowedCountries:["A|B"]}),
      publicCatalogPolicyCacheKey({...policy, allowedCountries:["A","B"]}));
    assert.notEqual(publicCatalogPolicyCacheKey({...policy, countryRules:{test:["A,B"]}}),
      publicCatalogPolicyCacheKey({...policy,countryRules:{test:["A","B"]}}));
    policy.allowedUniversityTypes.push("TypeABC");
    (await getPublicCatalogPolicy()).allowedUniversityTypes.push("TypeABC");
    assert.deepEqual((await getPublicCatalogPolicy()).allowedUniversityTypes, ["Type_%"]);
    const [shown,hidden] = await db.insert(universitiesTable).values([
      {name:"Visible School",country,universityType:"type_%"},
      {name:"Restricted School",country,universityType:"TypeABC"},
    ]).returning();
    const refs: string[] = [];
    for (const school of [shown,hidden]) {
      const [program] = await db.insert(programsTable).values({name:"Study", universityId:school.id}).returning();
      for (const [kind, entityId] of [["university",school.id],["program",program.id]] as const) {
        const publishedAt = new Date(Date.now()-10000);
        const [page] = await db.insert(websitePagesTable).values({title:"Example",status:"published",publishedAt,
          template:"detail-content:"+kind, slug:"_detail-content-"+kind+"-"+entityId+"-en"}).returning();
        await db.insert(websitePageVersionsTable).values({pageId:page.id,publishedAt,
          blocksSnapshot:[{blockType:"detail_content",content:{version:1,kind,entityId,locale:"en",sections:[]}}]});
        if (school.id === shown.id) refs.push(kind+":"+entityId);
      }
    }
    const links = async () => (await readContentNetworkNodes("en")).filter(n=>n.country===country)
      .map(n=>n.kind+":"+n.id).sort();
    assert.deepEqual(await links(), refs.sort());
    await db.update(settingsTable).set({publicCatalogCountryRules:{[country]:[]}}).where(eq(settingsTable.id, changed.id));
    clearPublicCatalogPolicyCache();
    assert.deepEqual(await links(), []);
  });
});
