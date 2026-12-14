import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { resolve } from "node:path";
assert.equal(process.env.DATABASE_URL,"postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
for(const [key,value] of Object.entries({STAGING_AUDIT_DISPOSABLE:"1",ALLOW_LIVE_INTEGRATIONS:"false",EMAIL_DELIVERY_DISABLED:"true",BACKGROUND_JOBS_ENABLED:"false"}))assert.equal(process.env[key],value);
const {db,pool,usersTable}=await import("@workspace/db");
assert.deepEqual((await pool.query("SELECT current_database() db,current_user role")).rows[0],{db:"fasos_apply_local",role:"fas_migrator"});
const {default:app}=await import("../src/app");
const {createSession}=await import("../src/lib/replitAuth");
const {drainLegacyNotificationOutbox,startLegacyNotificationOutbox,legacyNotificationOutboxRuntime}=await import("../src/lib/legacyNotificationOutbox");
const buses=await Promise.all([import("../src/lib/feedBus"),import("../src/lib/notificationBus"),import("../src/lib/publicCatalogInvalidationBus"),import("../src/lib/inbox/eventBus")]);
const web=express();web.use(app);
if(process.env.RUN_OUTBOX_BROWSER==="1"){const dist=resolve("../edcons/dist/public");web.use(express.static(dist));web.use((_req,res)=>res.sendFile(resolve(dist,"index.html")));}
const server=web.listen(0,"127.0.0.1");await once(server,"listening");
const origin=`http://127.0.0.1:${(server.address() as any).port}`,realFetch=globalThis.fetch,checks:string[]=[],ip=`198.19.${randomBytes(1)[0]}.${randomBytes(1)[0]}`,fault=`outbox_${randomBytes(6).toString("hex")}`;
globalThis.fetch=(async(url,options)=>{assert.equal(new URL(String(url)).origin,origin,"external request forbidden");return realFetch(url,options);})as typeof fetch;
const check=(name:string,a:unknown,b:unknown)=>{assert.deepEqual(a,b,name);checks.push(name);};
let faultInstalled=false;
let stopOwnedWorker: (()=>void)|null=null;
try{
  async function user(role:string){return(await db.insert(usersTable).values({email:`TEST-outbox-${role}-${randomUUID()}@findandstudy.com`,firstName:"TEST",lastName:"OUTBOX",role,isActive:true,emailVerified:true}).returning())[0];}
  const operator=await user("super_admin"),other=await user("super_admin"),source=await user("super_admin"),recipient=await user("student");
  async function cookie(actor:typeof operator,extra={}){return `sid=${await createSession({access_token:"synthetic",user:{...actor,replitId:`test-${actor.id}`,language:"en"},...extra},actor.id)}; csrf_token=${randomUUID()}`;}
  // Check rejection at issuance and again when a pre-existing row is read.
  async function rejectedCookie(extra: { originalSid: string } | { issued_at: number }) {
    await assert.rejects(cookie(operator, extra), /Invalid session binding/);
    const sid = randomBytes(32).toString("hex");
    const sess = { access_token: "synthetic", user: { id: operator.id, role: operator.role }, issued_at: Date.now(), ...extra };
    await pool.query("INSERT INTO sessions(sid,user_id,sess,expire) VALUES ($1,$2,$3,now()+interval '1 hour')", [sid,operator.id,sess]);
    return `sid=${sid}; csrf_token=${randomUUID()}`;
  }
  const auth=await cookie(operator),otherAuth=await cookie(other),base="/api/admin/notification-outbox";
  async function call(path="",body?:unknown,as=auth,extra:Record<string,string>={}){const r=await fetch(origin+base+path,{method:body===undefined?"GET":"POST",headers:{cookie:as,"x-csrf-token":as.split("csrf_token=")[1],"content-type":"application/json","X-Forwarded-For":ip,...extra},body:body===undefined?undefined:JSON.stringify(body)});return{status:r.status,body:await r.json()as any,cache:r.headers.get("cache-control")};}
  async function job(status="dead",kind="notification",attempts=8){const id=randomUUID();await pool.query(`INSERT INTO legacy_notification_outbox(id,kind,actor_user_id,actor_role,payload,status,attempts,created_at,last_error_code,claim_token,lease_until)
    VALUES($1,$2,$3,'super_admin',$4,$5,$6,to_timestamp(-extract(epoch from clock_timestamp())),'DISPATCH_FAILED',CASE WHEN $5='running' THEN $7::uuid ELSE NULL END,CASE WHEN $5='running' THEN now()+interval '2 minutes' ELSE NULL END)`,[id,kind,source.id,JSON.stringify({actorUserId:source.id,event:"operator.test",title:"SECRET TITLE",body:"SECRET BODY",externalEmail:null}),status,attempts,randomUUID()]);return id;}
  async function row(id:string,status="dead"){let cursor:string|undefined;for(let p=0;p<20;p++){const result=await call(`?status=${status}${cursor?`&cursor=${cursor}`:""}`);assert.equal(result.status,200);const found=result.body.rows.find((r:any)=>r.id===id);if(found)return found;cursor=result.body.nextCursor;if(!cursor)break;}throw Error("fixture not found");}
  const id=await job(),r=await row(id),cmd={requestKey:randomUUID(),expectedHash:r.expectedHash,action:"retry",reasonCode:"TRANSIENT_FAILURE_REVIEWED",confirm:true};
  check("read private and bounded",(await call()).cache,"private, no-store");check("payload and contact redacted",JSON.stringify(await call()).includes("SECRET"),false);
  check("worker unregistered before bootstrap",(await call()).body.workerRegistered,false);check("general schedulers stay disabled",(await call()).body.generalSchedulersEnabled,false);check("safe failed notification offers retry",r.actions,["retry","cancel"]);
  for(const role of ["admin","staff","agent","agent_staff","sub_agent","student"]){const a=await cookie(await user(role));check(`${role} cannot inspect`,(await call("",undefined,a)).status,403);check(`${role} cannot command`,(await call(`/${id}/command`,cmd,a)).status,403);}
  await pool.query(`UPDATE users SET permission_overrides='{"settings.edit":false}' WHERE id=$1`,[operator.id]);check("current explicit edit revocation",(await call(`/${id}/command`,cmd)).status,403);
  await pool.query(`UPDATE users SET permission_overrides='{"settings.view":false}' WHERE id=$1`,[operator.id]);check("current explicit read revocation",(await call()).status,403);
  await pool.query("UPDATE users SET permission_overrides=NULL WHERE id=$1",[operator.id]);
  const invalidCookie = await cookie(other);
  const otherSid = invalidCookie.split(";")[0].slice(4);
  await pool.query("UPDATE sessions SET sess=jsonb_set(sess::jsonb,'{originalUser}','{}'::jsonb) WHERE sid=$1", [otherSid]);
  check("legacy delegation marker denied", (await call("",undefined,invalidCookie)).status, 403);
  check("bearer cannot use operator session",(await call(`/${id}/command`,cmd,auth,{authorization:"Bearer synthetic-invalid"})).status,401);
  const imp=await rejectedCookie({originalSid:randomBytes(32).toString("hex")});check("unbound impersonation denied",(await call(`/${id}/command`,cmd,imp)).status,401);
  check("missing confirmation rejected",(await call(`/${id}/command`,{...cmd,confirm:false})).status,400);
  check("arbitrary reason and payload rejected",(await call(`/${id}/command`,{...cmd,reasonCode:"send again",payload:{}})).status,400);
  check("forged preview denied",(await call(`/${id}/command`,{...cmd,expectedHash:"0".repeat(64)})).status,409);
  const concurrent=await Promise.all([call(`/${id}/command`,cmd),call(`/${id}/command`,cmd)]);check("concurrent exact replay",concurrent.map(x=>x.status),[200,200]);check("one execution one replay",concurrent.map(x=>x.body.replay).sort(),[false,true]);
  await pool.query(`UPDATE users SET permission_overrides='{"settings.edit":false}' WHERE id=$1`,[operator.id]);
  check("prior receipt cannot bypass a new denial",(await call(`/${id}/command`,cmd)).status,403);
  check("edit denial preserves the authorized read",(await call()).status,200);
  await pool.query("UPDATE users SET permission_overrides=NULL WHERE id=$1",[operator.id]);
  check("UUID case normalizes exact replay",(await call(`/${id.toUpperCase()}/command`,{...cmd,requestKey:cmd.requestKey.toUpperCase()})).body.replay,true);
  check("attempt count preserved",(await pool.query("SELECT attempts FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].attempts,8);
  check("request collision denied",(await call(`/${id}/command`,{...cmd,action:"cancel",reasonCode:"NO_LONGER_REQUIRED"})).status,409);
  let dispatches=0;await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{dispatches++;throw Error("SYNTHETIC EXTRA ATTEMPT FAILED");}});check("one extra worker attempt",dispatches,1);check("failure returns dead",(await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[id])).rows[0].status,"dead");
  check("second manual retry not offered",(await row(id)).actions,["cancel"]);check("second operator cannot exceed budget",(await call(`/${id}/command`,{...cmd,requestKey:randomUUID(),expectedHash:(await row(id)).expectedHash},otherAuth)).status,409);
  for(const state of ["attempting","review","settled"]){const jid=await job();await pool.query("INSERT INTO legacy_notification_delivery_claims(outbox_id,user_id,channel,state) VALUES($1,$2,'email',$3)",[jid,recipient.id,state]);const j=await row(jid);check(`${state} external claim never offers retry`,j.actions,["cancel"]);check(`${state} forged retry denied`,(await call(`/${jid}/command`,{...cmd,requestKey:randomUUID(),expectedHash:j.expectedHash})).status,409);}
  for(const kind of ["application_reconcile","student_reconcile","document_reconcile"]){const jid=await job("dead",kind);check(`${kind} not blindly replayable`,(await row(jid)).actions,["cancel"]);}
  const running=await job("running"),runningRow=await row(running,"running");check("running lease has no operator action",runningRow.actions,[]);check("running cancel denied",(await call(`/${running}/command`,{...cmd,requestKey:randomUUID(),expectedHash:runningRow.expectedHash,action:"cancel",reasonCode:"NO_LONGER_REQUIRED"})).status,409);
  const cancelId=await job("review"),cancelRow=await row(cancelId,"review"),cancel={...cmd,requestKey:randomUUID(),expectedHash:cancelRow.expectedHash,action:"cancel",reasonCode:"MANUAL_RECONCILIATION_REQUIRED"};
  await pool.query(`CREATE FUNCTION ${fault}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='legacy_outbox_operator' THEN RAISE EXCEPTION 'SYNTHETIC AUDIT FAILURE'; END IF; RETURN NEW; END $$;CREATE TRIGGER ${fault} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fault}()`);faultInstalled=true;
  check("audit failure visible",(await call(`/${cancelId}/command`,cancel)).status,500);check("audit failure rolls back state",(await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[cancelId])).rows[0].status,"review");check("audit failure rolls back receipt",(await pool.query("SELECT count(*)::int n FROM legacy_outbox_operator_receipts WHERE outbox_id=$1",[cancelId])).rows[0].n,0);
  await pool.query(`DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`);faultInstalled=false;
  check("cancel with reason succeeds",(await call(`/${cancelId}/command`,cancel)).status,200);check("cancel replay exact",(await call(`/${cancelId}/command`,cancel)).body.replay,true);
  await assert.rejects(pool.query("DELETE FROM legacy_outbox_operator_receipts WHERE outbox_id=$1",[cancelId]),/immutable/);checks.push("operator receipt immutable");
  const drift=await job(),driftRow=await row(drift);await pool.query("UPDATE legacy_notification_outbox SET status='queued' WHERE id=$1",[drift]);check("worker state drift invalidates preview",(await call(`/${drift}/command`,{...cmd,requestKey:randomUUID(),expectedHash:driftRow.expectedHash})).status,409);
  check("unbounded page size rejected",(await call("?limit=100000")).status,400);
  for(let i=0;i<27;i++)await job("cancelled");
  const first=await call("?status=cancelled"),second=await call(`?status=cancelled&cursor=${first.body.nextCursor}`);
  check("page bounded to 25",first.body.rows.length,25);assert.ok(first.body.nextCursor);checks.push("page cursor present");
  check("keyset pages disjoint",first.body.rows.some((a:any)=>second.body.rows.some((b:any)=>a.id===b.id)),false);
  const stale=await rejectedCookie({issued_at:Date.now()-25*3600000});check("expired direct session denied",(await call("",undefined,stale)).status,401);
  stopOwnedWorker=startLegacyNotificationOutbox();
  check("independent worker registered with general jobs disabled",(await call()).body.workerRegistered,true);
  check("general flag does not misreport independent worker",(await call()).body.generalSchedulersEnabled,false);
  if(process.env.RUN_OUTBOX_BROWSER==="1"){
    const {chromium}=await import("playwright-core");const browser=await chromium.launch({executablePath:"/usr/bin/chromium",headless:true,args:["--no-sandbox"]});
    try{for(const [language,width]of[["en",1440],["tr",390],["ar",390]]as const){await pool.query("UPDATE users SET language=$2 WHERE id=$1",[operator.id,language]);const context=await browser.newContext({viewport:{width,height:1000}});await context.addCookies(auth.split("; ").map(v=>{const[n,value]=v.split("=");return{name:n,value,url:origin};}));const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));await page.goto(origin+"/admin/system-health");await page.getByTestId("legacy-outbox-panel").getByRole("button",{name:language==="tr"?"Kuyruğu incele":"Inspect queue",exact:true}).click();await page.getByTestId("legacy-outbox-panel").getByRole("button",{name:language==="tr"?"İptali incele":"Review cancellation",exact:true}).filter({visible:true}).first().waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);
      const panel=page.getByTestId("legacy-outbox-panel");await panel.getByText(language==="tr"?"İç bildirim worker'ı bu API sürecinde kayıtlı.":"Internal notification worker is registered in this API process.",{exact:false}).waitFor();await panel.getByRole("button",{name:language==="tr"?"İptali incele":"Review cancellation",exact:true}).filter({visible:true}).first().click();
      const preview=panel.getByRole("region",{name:language==="tr"?"Komut önizlemesi":"Command preview"});await page.waitForFunction(()=>document.activeElement?.getAttribute("aria-label")==="Command preview"||document.activeElement?.getAttribute("aria-label")==="Komut önizlemesi");const target=(await preview.locator("p").first().innerText()).trim();
      await preview.locator("select").selectOption("NO_LONGER_REQUIRED");await preview.getByRole("checkbox").check();
      await panel.screenshot({path:`/tmp/outbox-operator-${language}-${width}.png`});
      await preview.getByRole("button",{name:language==="tr"?"Komutu onayla":"Confirm command",exact:true}).click();
      await panel.getByText(language==="tr"?"Komut kaydedildi. Güncel durumu görmek için yenileyin.":"Command recorded. Refresh to inspect current state.",{exact:true}).waitFor();
      assert.equal((await pool.query("SELECT status FROM legacy_notification_outbox WHERE id=$1",[target])).rows[0].status,"cancelled");
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.deepEqual(errors,[]);
      await context.close();checks.push(`actual built UI command ${language} ${width}`);}}finally{await browser.close();}
  }
  stopOwnedWorker();stopOwnedWorker();
  check("idempotent stop unregisters worker",legacyNotificationOutboxRuntime().workerRegistered,false);
  await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{}});stopOwnedWorker=null;
  stopOwnedWorker=startLegacyNotificationOutbox();check("restart remains registered after double stop",legacyNotificationOutboxRuntime().workerRegistered,true);stopOwnedWorker();await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{}});stopOwnedWorker=null;

  console.log(JSON.stringify({passed:checks.length,checks,actualProviderRequests:0}));
}finally{
  if(stopOwnedWorker){stopOwnedWorker();await drainLegacyNotificationOutbox({limit:1,dispatch:async()=>{}});}
  if(faultInstalled)await pool.query(`DROP TRIGGER ${fault} ON audit_logs;DROP FUNCTION ${fault}()`);
  globalThis.fetch=realFetch;for(const module of buses)for(const bus of Object.values(module))if(bus&&typeof bus==="object"&&"shutdown"in bus)await(bus as {shutdown:()=>Promise<void>}).shutdown();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await pool.end();
}
