import { randomUUID } from "node:crypto";
import { usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { crmLoginAccess, crmRequired,currentCrmScope } from "./crmCeiling";
import { groupFor, type Rule } from "./webinars";
import { isWorkAdmin, workTx, type WorkActor } from "./workPipelines";
import { createWorkEmailCampaign, workEmailDeliveryEnabled } from "./workEmailCampaigns";
import { createWorkMessageCampaign } from "./workMessageCampaigns";
import { isLiveIntegrationsEnabled } from "./inbox/liveMode";
import { backgroundJobsEnabled } from "./backgroundJobs";

type Claim={actor:WorkActor;id:string;rule:Rule;requestId:string;card:{id:string;revision:number}};
export async function claimReminder(channels:string[]):Promise<Claim|null>{
  return workTx(async(c,t)=>{
    const row=(await c.query(`SELECT e.id,e.settings,e.updated_by,e.branch_id,e.starts_at,r.user_id,k.id AS card_id,k.revision,k.document,rule
      FROM local_work_pipelines.events e
      JOIN local_work_pipelines.event_responses r ON r.tenant_id=e.tenant_id AND r.event_id=e.id AND r.answer
      JOIN local_work_pipelines.cards k ON k.tenant_id=e.tenant_id AND k.board_id=e.id AND k.id=r.card_id
      CROSS JOIN LATERAL jsonb_array_elements(e.settings->'reminders') rule
      WHERE e.tenant_id=$1 AND e.settings->>'status'='published' AND e.starts_at>now() AND e.starts_at<=now()+interval '30 days'
      AND k.document->>'removedAt' IS NULL AND rule->>'channel'=ANY($2::text[])
      AND CASE rule->>'channel' WHEN 'email' THEN r.email_opt_in ELSE r.wa_opt_in END
      AND e.starts_at - make_interval(mins=>(rule->>'minutes')::int) BETWEEN now()-interval '10 minutes' AND now()
      AND NOT EXISTS(SELECT 1 FROM local_work_pipelines.event_reminders d WHERE d.tenant_id=e.tenant_id AND d.event_id=e.id
        AND d.user_id=r.user_id AND d.starts_at=e.starts_at AND d.channel=rule->>'channel' AND d.minutes=(rule->>'minutes')::int)
      ORDER BY e.starts_at,r.user_id LIMIT 1 FOR UPDATE OF e,r,k SKIP LOCKED`,[t,channels])).rows[0];
    if(!row)return null;
    const rule:Rule=row.rule;
    const tx=drizzle(c);
    const person=async(id:number)=>(await tx.select().from(usersTable).where(eq(usersTable.id,id)).for("share"))[0];
    const admin=await person(row.updated_by),user=await person(row.user_id);
    const scope=user?.isActive&&!user.deletedAt&&user.emailVerified?await currentCrmScope(tx,user):null;
    const valid=!!(scope&&scope.branches.includes(row.branch_id)&&row.settings.audiences.includes(groupFor(user.role,scope.kind))&&
      admin?.isActive&&!admin.deletedAt&&admin.emailVerified&&isWorkAdmin(admin)&&(admin.role==="super_admin"||admin.branchId===row.branch_id)&&
      (!crmRequired()||((await crmLoginAccess(tx,admin,false))?.permissions.includes("dashboard.view")&&(await crmLoginAccess(tx,user,false))?.accessMode==="approved"))&&
      (rule.channel==="email"?user.email===row.document.email:user.phoneE164&&user.phoneE164===row.document.phone));
    const requestId=randomUUID();
    const inserted=await c.query(`INSERT INTO local_work_pipelines.event_reminders(tenant_id,event_id,user_id,starts_at,channel,minutes,request_id,state)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,[t,row.id,row.user_id,row.starts_at,rule.channel,rule.minutes,requestId,valid?"claimed":"blocked"]);
    if(!valid||!inserted.rowCount)return null;
    return {actor:{id:admin.id,role:admin.role,branchId:admin.branchId},id:row.id,requestId,card:{id:row.card_id,revision:row.revision},rule};
  });
}
// The pipeline sender rechecks board access, approved template, card revision
// and suppression. A crash with an uncertain outcome stays claimed for review.
export async function runEventReminders(){
  if(!backgroundJobsEnabled())return;
  const enabled=[...(workEmailDeliveryEnabled()?["email"]:[]),...(isLiveIntegrationsEnabled()?["whatsapp"]:[])];
  if(!enabled.length)return;
  for(let i=0;i<50;i++){
    const next=await claimReminder(enabled);
    if(!next)return;
    const {actor,id,requestId,card,rule:r}=next;
    const base={requestId,name:"Event reminder · "+id,cards:[card]};
    let state="blocked";
    try{
      const campaign=r.channel==="email"
        ?await createWorkEmailCampaign(actor,id,{...base,templateVersionId:r.template,senderAccountId:r.sender,senderRevision:r.revision})
        :await createWorkMessageCampaign(actor,id,{...base,templateId:r.template,channelAccountId:r.sender});
      if(campaign.summary.queued)state="queued";
    }catch{ /* no blind re-send */ }
    await workTx((c,t)=>c.query("UPDATE local_work_pipelines.event_reminders SET state=$3 WHERE tenant_id=$1 AND request_id=$2 AND state='claimed'",[t,requestId,state]));
  }
}
