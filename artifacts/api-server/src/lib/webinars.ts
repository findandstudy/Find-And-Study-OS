import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import sharp from "sharp";
import { z } from "zod";
import { currentCrmScope } from "./crmCeiling";
import { lockInteractiveActor } from "./writeAuthority";
import { event, sameWorkBranch, isWorkAdmin, readWorkBoard, validateWorkMembers, workBoardBranch, workBoardInput,
  workCardInput, WorkError, workTx, WP_UUID, type WorkBoard, type WorkCard } from "./workPipelines";
import { approvedCampaignEmailOptions } from "./workEmailCampaigns";
import { CRM_UAT_WHATSAPP_ACCOUNT, CRM_UAT_WHATSAPP_TEMPLATE } from "./inbox/crmCampaignUat";
import { isLiveIntegrationsEnabled } from "./inbox/liveMode";
import { backgroundJobsEnabled } from "./backgroundJobs";

const positive=z.number().int().positive().max(2147483647);
const audience=z.enum(["student","agent","sub_agent","staff"]);
export type Audience=z.infer<typeof audience>;
const reminder=z.object({channel:z.enum(["email","whatsapp"]),minutes:positive.max(43200),
  template:positive,sender:positive,revision:positive}).strict();
export type Rule=z.infer<typeof reminder>;
const schema=z.object({
  id:WP_UUID,pipelineId:WP_UUID.nullable().optional(),revision:z.number().int().nonnegative(),branchId:positive,responsible:positive,
  title:z.string().trim().min(2).max(105),description:z.string().trim().min(1).max(5000),
  kind:z.enum(["webinar","event"]),mode:z.enum(["online","onsite","hybrid"]),
  venue:z.string().trim().max(300),meeting:z.string().trim().max(1500),
  start:z.string().datetime(),zone:z.string().min(1).max(80),duration:positive.max(1440),
  status:z.enum(["draft","published","cancelled"]),audiences:z.array(audience).min(1).max(4),
  reminders:z.array(reminder).max(8),media:z.array(z.union([z.number().int().min(0).max(3),
    z.string().max(250000),z.null()])).max(4)
}).strict();
type Details=Omit<z.infer<typeof schema>,"media"|"revision">&{stages:string[];slots:number[]};
type Row={settings:Details;revision:number;updated_by:number};
type User=Awaited<ReturnType<typeof lockInteractiveActor>>["actor"];
export type Viewer={actor:User;admin:boolean;branches:number[];group:Audience};
export function groupFor(role:string,kind:string):Audience|null {
  if(kind==="STUDENT_SELF" && role==="student") return "student";
  if(kind==="AGENCY" && (role==="agent"||role==="sub_agent"))return role;
  return kind==="CENTRAL"||kind==="BRANCH"?"staff":null;
}
export function visible(v:Viewer,s:Details) {
  return (v.actor.role==="super_admin"||v.branches.includes(s.branchId)) &&
    (v.admin || (s.status!=="draft" && s.audiences.includes(v.group)));
}
export type Context={c:PoolClient;t:string;v:Viewer};
export async function withViewer<T>(req:Request,manage:boolean,fn:(ctx:Context)=>Promise<T>) {
  return workTx(async(c,t)=>{
    const {actor,permissions}=await lockInteractiveActor(c,req);
    const scope=await currentCrmScope(drizzle(c),actor);
    const group=scope && groupFor(actor.role,scope.kind);
    const admin=isWorkAdmin(actor) && permissions.has("dashboard.view");
    if(!scope||!group||(manage&&!admin)||req.aborted) throw new WorkError(403,"Event access denied");
    const result=await fn({c,t,v:{actor,admin,group,branches:scope.branches}});
    if(req.aborted)throw new WorkError(409,"Request interrupted");
    return result;
  });
}
// A related workspace board never owns RSVP cards or changes Connected Sources.
export async function eventPipelines({c,t,v}:Context, branchId:number, id?:string, lock=false) {
  positive.parse(branchId);
  if (!v.admin || !isWorkAdmin(v.actor) || !sameWorkBranch(v.actor,{branchId}) ||
      (v.actor.role !== "super_admin" && !v.branches.includes(branchId))) {
    throw new WorkError(403,"Event access denied");
  }
  const result=await c.query<{id:string;name:string}>(`
    SELECT b.id,b.document->>'name' AS name
    FROM local_work_pipelines.boards b
    JOIN branches br ON br.id=$2 AND br.archived_at IS NULL
    WHERE b.tenant_id=$1 AND b.document->'branchId'=to_jsonb($2::int)
      AND ($3::uuid IS NULL OR b.id=$3)
      AND b.document->>'archived' IS DISTINCT FROM 'true'
      AND NOT EXISTS (SELECT 1 FROM local_work_pipelines.events e
                      WHERE e.tenant_id=b.tenant_id AND e.id=b.id)
    ORDER BY lower(b.document->>'name'),b.id`+(lock?" FOR SHARE OF b":""),[t,branchId,id??null]);
  return result.rows;
}

export async function options(c:PoolClient) {
  const email=await approvedCampaignEmailOptions(c);
  const templates=(await c.query("SELECT id,name,language FROM message_templates WHERE channel IN ('whatsapp','all') AND is_active AND lower(approval_status)='approved' AND nullif(trim(external_template_name),'') IS NOT NULL AND external_template_name<>$1 ORDER BY name",[CRM_UAT_WHATSAPP_TEMPLATE])).rows;
  const accounts=(await c.query(`SELECT id, display_name AS "displayName" FROM channel_accounts WHERE channel='whatsapp' AND provider='zernio' AND is_active AND status='active' AND external_account_id<>$1 ORDER BY id`,[CRM_UAT_WHATSAPP_ACCOUNT])).rows;
  return {email,whatsapp:{templates,accounts,deliveryEnabled:backgroundJobsEnabled()&&isLiveIntegrationsEnabled()}};
}
function valid(x:boolean,message:string):asserts x {
  if(!x)throw new WorkError(400,message);
}
export function validateEvent(input:unknown){
  const data=schema.parse(input);
  try {new Intl.DateTimeFormat("en",{timeZone:data.zone}).format(new Date(data.start));}
  catch {throw new WorkError(400,"Invalid event time zone");}
  valid(data.zone==="UTC"||/^[a-z_+-]+(\/[a-z_0-9+-]+)+$/i.test(data.zone),"Select an IANA time zone");
  valid(data.mode==="online"||!!data.venue,"Enter a venue");
  if(data.mode!=="onsite"||data.meeting){
    const url=URL.canParse(data.meeting)?new URL(data.meeting):null;
    valid(!!url && url.protocol==="https:"&&!url.username&&!url.password,"Enter a secure meeting link");
  }
  valid(new Set(data.reminders.map(r=>r.channel+":"+r.minutes)).size===data.reminders.length,"Duplicate reminder");
  return data;
}
async function encodeAsset(value:string) {
  valid(/^data:image\/(jpeg|png|webp);base64,[a-z0-9+/]+=*$/i.test(value),"Use JPG, PNG or WebP");
  try {
    const src=sharp(Buffer.from(value.split(",")[1],"base64"),{limitInputPixels:12000000});
    const info=await src.metadata();
    valid(["jpeg","png","webp"].includes(info.format),"Invalid image");
    const bytes=await src.rotate().resize(1600,1200,{fit:"inside",withoutEnlargement:true}).webp({quality:86}).toBuffer();
    valid(bytes.length<=500000,"Image too large");
    return bytes.toString("base64");
  }catch{throw new WorkError(400,"Invalid or oversized image");}
}
async function one({c,t,v}:Context,id:string,write=false) {
  const row=(await c.query<Row>(`SELECT settings,revision,updated_by FROM local_work_pipelines.events WHERE tenant_id=$1 AND id=$2 `+(write?"FOR UPDATE":"FOR SHARE"),[t,WP_UUID.parse(id)])).rows[0];
  if(!row||!visible(v,row.settings))throw new WorkError(404,"Event unavailable");
  return row;
}
export async function media(ctx:Context,id:string,slot:string){
  await one(ctx,id);
  valid(/^[0-3]$/.test(slot),"Invalid image");
  const value=(await ctx.c.query("SELECT assets->>$3::int AS value FROM local_work_pipelines.events WHERE tenant_id=$1 AND id=$2",[ctx.t,id,slot])).rows[0]?.value;
  if(!value)throw new WorkError(404,"Image unavailable");
  return Buffer.from(value,"base64");
}
export async function listEvents(ctx:Context,id?:string) {
  const {c,t,v}=ctx;
  const rows=id?[await one(ctx,id)]:(await c.query<Row>(`SELECT settings,revision,updated_by FROM local_work_pipelines.events
    WHERE tenant_id=$1 AND ($2::boolean OR branch_id=ANY($3::int[])) AND ($4::boolean OR
      (settings->>'status'<>'draft' AND settings->'audiences' ? $5)) ORDER BY starts_at,id`,
    [t,v.actor.role==="super_admin",v.branches,v.admin,v.group])).rows;
  const ids=rows.map(r=>r.settings.id);
  const responses=(await c.query(`SELECT event_id AS id,user_id AS "userId",answer,attended,email_opt_in AS email,wa_opt_in AS whatsapp,
      CASE WHEN $4::boolean THEN k.document->>'contactName' END AS name FROM local_work_pipelines.event_responses r
      JOIN local_work_pipelines.cards k ON k.tenant_id=r.tenant_id AND k.board_id=r.event_id AND k.id=r.card_id
      WHERE r.tenant_id=$1 AND r.event_id=ANY($2::uuid[]) AND ($4::boolean OR r.user_id=$3) ORDER BY responded_at`,[t,ids,v.actor.id,v.admin])).rows;
  const jobs=v.admin&&id?(await c.query("SELECT state,channel,count(*)::int AS count FROM local_work_pipelines.event_reminders WHERE tenant_id=$1 AND event_id=$2 GROUP BY state,channel",[t,id])).rows:[];
  const detail=id && v.admin ? rows[0]?.settings : undefined;
  const pipeline=detail?.pipelineId ? (await eventPipelines(ctx,detail.branchId,detail.pipelineId))[0] : undefined;
  return {admin:v.admin,events:rows.map(({settings:s,revision})=>{
    const replies=responses.filter(x=>x.id===s.id);
    const yes=replies.filter(x=>x.answer).length;
    const display={id:s.id,title:s.title,description:s.description,kind:s.kind,mode:s.mode,venue:s.venue,meeting:s.status==="cancelled"?"":s.meeting,
      zone:s.zone,start:s.start,duration:s.duration,slots:s.slots,status:s.status,revision,
      channels:[...new Set(s.reminders.map(x=>x.channel))],mine:replies.find(x=>x.userId===v.actor.id)??null};
    const {pipelineId,...managed}=s;
    return v.admin?{...display,...managed,
      ...(id ? {pipeline,pipelineUnavailable:!!pipelineId&&!pipeline} : {}),yes,no:replies.length-yes,attended:replies.filter(x=>x.attended===true).length,
      replies:id?replies:[],jobs}:display;
  })};
}
function subject(s:Details){
  return s.title+" · "+new Intl.DateTimeFormat("en-GB",{timeZone:s.zone,dateStyle:"medium",timeStyle:"short"}).format(new Date(s.start))+" "+s.zone;
}
export async function saveEvent(ctx:Context,body:unknown) {
  const {c,t,v}=ctx;
  if(!v.admin || !isWorkAdmin(v.actor)) throw new WorkError(403,"Event access denied");
  const {revision,media:assets,...data}=validateEvent(body);
  const {id,branchId,responsible}=data;
  const old=revision?await one(ctx,id,true):null;
  if(old && (old.revision!==revision||old.settings.branchId!==branchId))throw new WorkError(409,"Reload the event before editing");
  const existing=old?(await readWorkBoard(c,t,id,v.actor,true)).document:undefined;
  await workBoardBranch(c,v.actor,branchId,existing);
  if(v.actor.role!=="super_admin"&&!v.branches.includes(branchId))throw new WorkError(403,"Event access denied");
  // Omission preserves legacy edits and inaccessible links. Only explicit null detaches.
  if(data.pipelineId===undefined) data.pipelineId=old?.settings.pipelineId??null;
  else if(data.pipelineId){
    const [board]=await eventPipelines(ctx,branchId,data.pipelineId,true);
    if(!board)throw new WorkError(409,"Pipeline unavailable");
    data.pipelineId=board.id;
  }
  await validateWorkMembers(c,[responsible],branchId);
  if(data.reminders.length && data.status!=="cancelled"){
    const allowed=await options(c);
    for(const r of data.reminders){
      const opt=allowed[r.channel];
      valid(opt.templates.some(o=>o.id===r.template)&&opt.accounts.some(o=>o.id===r.sender&&("revision" in o?o.revision===r.revision:true)),"Select approved template and active sender");
    }
  }
  const previous=old?(await c.query("SELECT assets FROM local_work_pipelines.events WHERE tenant_id=$1 AND id=$2",[t,id])).rows[0].assets:[];
  const images=[];
  for(const entry of assets) {
    if(typeof entry==="number")valid(!!previous[entry],"Unknown image");
    images.push(typeof entry==="number"?previous[entry]:entry?await encodeAsset(entry):null);
  }
  const now=new Date().toISOString();
  const stages=old?.settings.stages??[randomUUID(),randomUUID()];
  const settings:Details={...data,stages,slots:images.flatMap((x,i)=>x?[i]:[])};
  const name=(data.kind==="event"?"Event · ":"Webinar · ")+data.title;
  const log=event(v.actor.id,"event."+data.status,subject(settings));
  if(existing){
    valid(!existing.archived&&stages.every(x=>existing.stages.some(y=>y.id===x)),"Restore the linked pipeline and its response stages first");
    const board={...existing,name,memberIds:[...new Set([...existing.memberIds.filter(x=>x!==old!.settings.responsible),responsible])],updatedAt:now,history:[log,...existing.history]};
    await c.query("UPDATE local_work_pipelines.boards SET document=$3,revision=revision+1 WHERE tenant_id=$1 AND id=$2",[t,id,board]);
    await c.query(`UPDATE local_work_pipelines.events SET settings=$3,assets=$4,starts_at=$5,revision=revision+1,updated_at=now(),updated_by=$6 WHERE tenant_id=$1 AND id=$2`,[t,id,settings,JSON.stringify(images),data.start,v.actor.id]);
    // Any prior campaign snapshot must be revalidated after a change of schedule, scope or status.
    await c.query(`UPDATE local_work_pipelines.cards k SET document=document||jsonb_build_object('title',$3::text,'assigneeId',$4::int,'updatedAt',$5::text),revision=revision+1
      WHERE tenant_id=$1 AND board_id=$2 AND source_kind='webinar'`,[t,id,subject(settings),responsible,now]);
  }else{
    const board:WorkBoard={...workBoardInput.parse({branchId,name,memberIds:[responsible],stages:[
      {id:stages[0],name:"Going",color:"#059669"},{id:stages[1],name:"Not going",color:"#dc6045",result:"closed"}]}),
      id,createdBy:v.actor.id,createdAt:now,updatedAt:now,history:[log]};
    await c.query("INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",[t,id,board]);
    await c.query("INSERT INTO local_work_pipelines.events(tenant_id,id,branch_id,settings,assets,starts_at,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)",[t,id,branchId,settings,JSON.stringify(images),data.start,v.actor.id]);
  }
  return {id,revision:revision+1};
}
export async function answer(ctx:Context,id:string,body:unknown){
  const {c,t,v}=ctx;
  const {actor}=v;
  const input=z.object({answer:z.boolean(),email:z.boolean(),whatsapp:z.boolean(),revision:positive}).strict().parse(body);
  const {settings:s,revision}=await one(ctx,id,true);
  if(revision!==input.revision||s.status!=="published"||Date.parse(s.start)<=Date.now()||!s.audiences.includes(v.group))throw new WorkError(409,"RSVP closed or changed");
  const board=(await readWorkBoard(c,t,id,undefined,true)).document;
  const stageId=s.stages[input.answer?0:1];
  valid(!board.archived&&board.branchId===s.branchId&&board.stages.some(x=>x.id===stageId),"Response pipeline unavailable");
  const prev=(await c.query(`SELECT r.*,k.document FROM local_work_pipelines.event_responses r JOIN local_work_pipelines.cards k ON k.tenant_id=r.tenant_id AND k.id=r.card_id AND k.board_id=r.event_id
    WHERE r.tenant_id=$1 AND r.event_id=$2 AND r.user_id=$3 FOR UPDATE`,[t,id,actor.id])).rows[0];
  const email=input.answer&&input.email&&s.reminders.some(x=>x.channel==="email");
  const whatsapp=input.answer&&input.whatsapp&&s.reminders.some(x=>x.channel==="whatsapp");
  if(whatsapp)valid(!!actor.phoneE164,"Add a phone number to your profile first");
  if(prev&&prev.answer===input.answer&&prev.email_opt_in===email&&prev.wa_opt_in===whatsapp)return {ok:true};
  const now=new Date().toISOString();
  const cardId=prev?.card_id??randomUUID();
  const log=event(actor.id,"webinar.rsvp",input.answer?"Going":"Not going");
  const fields={title:subject(s),stageId,assigneeId:s.responsible,contactName:[actor.firstName,actor.lastName].filter(Boolean).join(" ")||actor.email,
    email:actor.email,phone:actor.phoneE164||actor.phone||""};
  if(prev){
    if(prev.document.removedAt)throw new WorkError(409,"Response archived");
    const card={...prev.document,...fields,updatedAt:now,history:[log,...prev.document.history]};
    await c.query("UPDATE local_work_pipelines.cards SET document=$4,revision=revision+1 WHERE tenant_id=$1 AND board_id=$2 AND id=$3",[t,id,cardId,card]);
  }else{
    const card:WorkCard={...workCardInput.parse(fields),id:cardId,createdAt:now,updatedAt:now,history:[log],notes:[]};
    await c.query("INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document,source_kind,source_key) VALUES($1,$2,$3,$4,'webinar',$5)",[t,id,cardId,card,String(actor.id)]);
  }
  await c.query(`INSERT INTO local_work_pipelines.event_responses(tenant_id,event_id,user_id,card_id,answer,email_opt_in,wa_opt_in)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,event_id,user_id) DO UPDATE
    SET answer=excluded.answer,email_opt_in=excluded.email_opt_in,wa_opt_in=excluded.wa_opt_in,responded_at=now()`,[t,id,actor.id,cardId,input.answer,email,whatsapp]);
  return {ok:true};
}
export async function attendance(ctx:Context,id:string,body:unknown){
  const {c,t,v}=ctx;
  const {settings:s}=await one(ctx,id,true);
  const input=z.object({userId:positive,attended:z.boolean().nullable()}).strict().parse(body);
  if(s.status!=="published"||Date.parse(s.start)>Date.now())throw new WorkError(409,"Attendance opens at the start");
  const row=await c.query("UPDATE local_work_pipelines.event_responses SET attended=$4,recorded_by=$5,recorded_at=now() WHERE tenant_id=$1 AND event_id=$2 AND user_id=$3 RETURNING card_id",[t,id,input.userId,input.attended,v.actor.id]);
  if(!row.rowCount)throw new WorkError(404,"No response");
  const log=event(v.actor.id,"webinar.attendance",input.attended===null?"Unmarked":input.attended?"Present":"Absent");
  await c.query(`UPDATE local_work_pipelines.cards SET revision=revision+1,document=jsonb_set(document,'{history}', $4::jsonb || (document->'history')) WHERE tenant_id=$1 AND board_id=$2 AND id=$3`,[t,id,row.rows[0].card_id,JSON.stringify([log])]);
  return {ok:true};
}
