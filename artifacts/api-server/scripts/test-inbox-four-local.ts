import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { parseWhatsAppWebhook,isWithin24hWindow } from "../src/lib/inbox/channels/whatsapp";
import { parseMessengerWebhook } from "../src/lib/inbox/channels/messenger";
import { parseInstagramWebhook } from "../src/lib/inbox/channels/instagram";
import { telegramPrivateMessage } from "../src/lib/inbox/channels/telegramOffline";
import { existingZernioWebhookAccount } from "../src/lib/inbox/webhookAccountIdentity";
import { accountCapabilities } from "../src/lib/inbox/channelAccountManagementPolicy";
import { replyPolicy } from "../../edcons/src/components/inbox/replyPolicy";
import { getInboxAttachmentPreviewKind as preview } from "../../edcons/src/components/inbox/attachmentMediaUrl";

for(const channel of ["whatsapp","instagram","messenger","telegram"]) test(channel+" capability",()=>{
  assert.equal(replyPolicy(channel).templates,channel==="whatsapp");
  assert.equal(replyPolicy(channel).windowed,channel!=="telegram");
  assert.equal(accountCapabilities(channel,"direct").inboxSupported,!replyPolicy(channel,"direct").setupOnly);
  assert.equal(accountCapabilities(channel,"zernio").inboxSupported,true);
});
test("ambiguous or inactive accounts cannot reuse another thread",()=>{
 const one={channel:"facebook",isActive:true};
 assert.equal(existingZernioWebhookAccount([one],"messenger").kind,"existing");
 for(const rows of [[one,one],[{...one,isActive:false}],[{...one,channel:"instagram"}]])
   assert.equal(existingZernioWebhookAccount(rows,"messenger").kind,"blocked");
});
for(const [channel,parse] of [["instagram",parseInstagramWebhook],["messenger",parseMessengerWebhook]] as const){
 test(channel+" isolates inbound content from echoes and receipt events",()=>{
   const event={timestamp:123456,sender:{id:"sender"},recipient:{id:"page"},message:{mid:"m1",text:"Hello",attachments:[{type:"image"}]}};
   const input={entry:[{id:"page",messaging:[event,{...event,message:{...event.message,is_echo:true}},{delivery:{}},{read:{}},{message:{}}]}]};
   const rows=parse(input);
   assert.equal(rows.length,1);
   assert.equal(rows[0].channel,channel);
   assert.equal(rows[0].receivingAccountId,"page");
   assert.equal(rows[0].attachments?.[0].type,"image");
   assert.equal(parse(input)[0].externalMessageId,rows[0].externalMessageId);
 });
}
test("WhatsApp status events do not create messages",()=>{
 const value={statuses:[{id:"m",status:"read"}],messages:[{id:"m",type:"text",text:{body:"Test"},from:"000"}]};
 assert.equal(parseWhatsAppWebhook({entry:[{changes:[{value}]}]}).length,1);
});
test("24 hour boundaries and invalid timestamps",()=>{
 const now=Date.now();
 for(const d of [null,new Date(NaN),new Date(now+60000),new Date(now-86400000)]) assert.equal(isWithin24hWindow(d),false);
 assert.ok(isWithin24hWindow(new Date(now-60000)));
});
for(const [name,kind] of [["demo.pdf","pdf"],["demo.JFIF","image"],["demo.ogg","audio"],["demo.mp4","video"],["demo.bin","file"]])
 test("preview "+kind,()=>assert.equal(preview({name}),kind));
test("private telegram ids are stable across retries and scoped to chat and account",()=>{
 const message={chat:{id:11,type:"private"},from:{id:11,is_bot:false},message_id:1,date:100,text:"demo"};
 const id=telegramPrivateMessage("a",{message})!.externalMessageId;
 assert.equal(telegramPrivateMessage("a",{message})!.externalMessageId,id);
 assert.notEqual(telegramPrivateMessage("b",{message})!.externalMessageId,id);
 assert.notEqual(telegramPrivateMessage("a",{message:{...message,chat:{...message.chat,id:12},from:{...message.from,id:12}}})!.externalMessageId,id);
 for(const m of [{},{...message,text:""},{...message,chat:{id:11,type:"group"}},{...message,from:{id:11,is_bot:true}}])
  assert.equal(telegramPrivateMessage("a",{message:m}),null);
});
// Run the real policy body with in-memory records. No database or grant changes.
function extract(file:string,start:string,end:string,scope:Record<string,unknown>){
 const source=readFileSync(new URL("../src/lib/inbox/"+file+".ts",import.meta.url),"utf8");
 const part=source.slice(source.indexOf(start),end?source.indexOf(end,source.indexOf(start)):undefined);
 const js=ts.transpileModule(part,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const exports:Record<string,any>={};
 runInNewContext(js,{...scope,exports});
 return exports;
}
for(const type of ["lead","student"])test(type+" grant, branch and assignment",async()=>{
 const chain:any={};let record:any;
 for(const op of ["select","from","where"])chain[op]=()=>chain;
 chain.for=()=>[record];
 const stub=()=>null;
 const {visibleMatch}=extract("matchScope","export async function visibleMatch","",{
   studentsTable:{},leadsTable:{},branchesTable:{},isAdminRole:()=>false,and:stub,eq:stub,isNull:stub,
   isAgentSourcedAndBlockedForStaff:()=>false,canAccessAssignedRecord:(_:unknown,id:number,actor:number)=>id===actor
 });
 const check=(branchId:number,assignedToId:number,grant=true)=>{
   record={branchId,assignedToId,id:branchId};
   return visibleMatch(chain,{branchId:1,id:7,role:"staff"},new Set(grant?[type+"s.view"]:[]),{type,id:1});
 };
 assert.ok(await check(1,7));
 assert.equal(await check(2,7),null);
 assert.equal(await check(1,8),null);
 assert.equal(await check(1,7,false),null);
});
test("campaigns keep Telegram setup-only and independent WhatsApp gates",async()=>{
 const db:any={};for(const op of ["selectDistinct","from"])db[op]=()=>db;
 db.where=()=>[{channel:"telegram"}];
 for(const live of [true,false])for(const worker of [true,false]){
  const stub=()=>null;
  const {listCampaignChannels}=extract("campaignChannels","const campaignChannels","",{
   db,channelAccountsTable:{},isLiveIntegrationsEnabled:()=>live,emailDeliveryAllowed:()=>false,backgroundJobsEnabled:()=>worker,
   crmCampaignUatEnabled:()=>false,sql:stub,eq:stub,and:stub,or:stub,inArray:stub});
  const rows=await listCampaignChannels();
  assert.equal(rows.find((r:any)=>r.id==="telegram").deliveryEnabled,false);
  assert.equal(rows.find((r:any)=>r.id==="whatsapp").deliveryEnabled,worker&&live);
 }
});

// Check the insert conflict branch and receipt mapping with a fake persistence layer.
function snippet(file:string,from:string,until:string,deps:Record<string,unknown>){
 const src=readFileSync(new URL("../src/lib/inbox/"+file+".ts",import.meta.url),"utf8");
 const i=src.indexOf(from),j=src.indexOf(until,i+1);
 assert.ok(i>0 && j>i);
 return runInNewContext("(async()=>{"+src.slice(i,j)+"})()",deps);
}
test("replayed inbound event returns the existing message before downstream work",async()=>{
 const db:any={};
 for(const k of ["insert","values","select","from"])db[k]=()=>db;
 db.onConflictDoNothing=({target}:any)=>{assert.equal(target.join(","),"channel,externalMessageId");return db};
 db.returning=()=>[];db.where=()=>[{id:42}];
 const result=await snippet("processInbound","const insertedRows = await db","const inserted = insertedRows",{
 db,messagesTable:{channel:"channel",externalMessageId:"externalMessageId"},externalContact:{id:1},conversation:{id:2},
 channel:"telegram",message:{text:"demo",externalMessageId:"test"},isLinked:false,and:()=>null,eq:()=>null});
 assert.equal(result.duplicate,true);
 assert.equal(result.messageId,42);
});
for(const ok of [false,true])test("outbound acknowledgement maps to "+(ok?"sent":"failed")+" only",async()=>{
 let data:any;
 const db:any={update:()=>db,set:(value:any)=>{data=value;return db},where:()=>db,returning:()=>[data]};
 await snippet("outboundMessage","const sendOk = outcome.ok","if (sendOk) {",{
 db,outcome:{ok},externalAccountId:"fixture-line",messagesTable:{},eq:()=>null,hasAttachments:false,pending:{id:1}});
 assert.equal(data.metadata.zernioAccount,"fixture-line");
 assert.equal(data.status,ok?"sent":"failed");
 assert.equal(data.failedReason,ok?null:"send_failed");
});

test("channel support and automatic triggers remain separate",()=>{
 const {isAutoReplyChannelSupported:supported}=extract("botAutoReply","const DIRECT_AUTO_REPLY_CHANNELS","// --------",{});
 for(const channel of ["whatsapp","messenger","instagram"])assert.equal(supported(channel,"direct"),true);
 assert.equal(supported("telegram","direct"),false);
 assert.equal(supported("telegram","zernio"),true);
 const {isEligibleInboundBotTrigger:eligible}=extract("botAutoReply","export function isEligibleInboundBotTrigger","/**",{parseInboundMedia:()=>[]});
 const message={conversationChannel:"instagram",messageDirection:"inbound",content:"test",metadata:{}};
 assert.equal(eligible(message),true);
 for(const flag of ["systemEvent","botHandoffNote","simulated","botSent"])
   assert.equal(eligible({...message,metadata:{[flag]:true}}),false);
 assert.equal(eligible({...message,messageDirection:"outbound"}),false);
 assert.equal(eligible({...message,content:" "}),false);
});
test("protected media preview stays on the inbox route",async()=>{
 const {inboxAttachmentMediaUrl}=await import("../../edcons/src/components/inbox/attachmentMediaUrl");
 for(const url of ["https://demo.invalid/api/storage/objects/a.pdf","/api/storage/public-objects/b.jpg","https://zernio.com/demo"])
   assert.equal(inboxAttachmentMediaUrl(url,17,2),"/api/inbox/media/17/2");
});
