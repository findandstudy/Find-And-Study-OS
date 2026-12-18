import { createHash } from "node:crypto";
import { db, channelAccountsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { resolveOutboundConfig } from "./channelAccountConfig";
import { directTemplates, exactTemplate } from "./directTemplates";
import { sendWhatsAppTemplate, type WhatsAppConfig } from "./channels/whatsapp";
import { isLiveIntegrationsEnabled } from "./liveMode";

type Local = {id:number; externalTemplateName:string|null;language:string|null;content:string;variables:unknown};
export async function directLine(id:number, pipeline?:number|null) {
  if (!Number.isSafeInteger(id) || id<1 || !isLiveIntegrationsEnabled()) return null;
  const [row]=await db.select({id:channelAccountsTable.id,externalAccountId:channelAccountsTable.externalAccountId,
    displayName:channelAccountsTable.displayName,isDefault:channelAccountsTable.isDefault})
    .from(channelAccountsTable).where(and(eq(channelAccountsTable.id,id),eq(channelAccountsTable.provider,"direct"),
      eq(channelAccountsTable.channel,"whatsapp"),eq(channelAccountsTable.isActive,true),eq(channelAccountsTable.status,"active"))).limit(1);
  if(!row?.externalAccountId)return null;
  const config=await resolveOutboundConfig<WhatsAppConfig>("whatsapp",id,pipeline);
  if(!config?.accessToken || !config.businessAccountId || !/^\d+$/.test(config.businessAccountId)
      || config.phoneNumberId!==row.externalAccountId || !/^\d+$/.test(row.externalAccountId))return null;
  return {account:{...row,externalAccountId:row.externalAccountId},config};
}

export async function proveDirect(id:number,local:Local,pipeline?:number|null){
  const line=await directLine(id,pipeline);
  const rows=line && await directTemplates(line.config,line.account.externalAccountId);
  if(!rows || !line)return {ok:false,reason:"provider_unavailable"} as const;
  const template=exactTemplate(rows,local);
  if(!template)return {ok:false,reason:"not_approved"} as const;
  const binding=createHash("sha256").update(JSON.stringify(["direct-v1",id,line.account.externalAccountId,
    line.config.businessAccountId,local.id,template.name,template.language,template.bodyText,local.variables])).digest("hex");
  return {ok:true,template,binding,line} as const;
}

export async function dispatchDirect(proof:Extract<Awaited<ReturnType<typeof proveDirect>>,{ok:true}>,
  phone:string,parameters:string[],pipeline:number|null,guard:()=>Promise<void>){
  const {line,template}=proof;
  const fresh=await directLine(line.account.id,pipeline);
  if(!fresh || fresh.account.externalAccountId!==line.account.externalAccountId ||
    fresh.config.businessAccountId!==line.config.businessAccountId || fresh.config.accessToken!==line.config.accessToken ||
    !/^\+[1-9]\d{6,14}$/.test(phone) || parameters.length!==template.variableCount ||
    parameters.some(v=>!v.trim()))throw Error("direct_binding_changed");
  await guard();
  if(!isLiveIntegrationsEnabled())throw Error("direct_disabled");
  try {
    const receipt=await sendWhatsAppTemplate({singleAttempt:true,config:fresh.config,toPhoneE164:phone,
      templateName:template.name,language:template.language,parameters});
    if(receipt.ok && !receipt.simulated && receipt.externalMessageId?.trim())
      return {ok:true,externalMessageId:receipt.externalMessageId,broadcastId:undefined,error:undefined};
  } catch { /* The provider may have accepted the request. Never send again automatically. */ }
  return {ok:false,error:"delivery_unconfirmed",externalMessageId:undefined,broadcastId:undefined};
}
