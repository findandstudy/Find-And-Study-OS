import { timingSafeEqual } from "node:crypto";
import { telegramPrivateMessage } from "./telegramOffline";
import type { LocalMedia } from "../directMedia";

type Config = { botToken?: string; webhookSecret?: string };
type Stored = { fileId:string; bot:string; name:string; mime:string; type:string };
const MAX = 5 * 1024 * 1024;
const numeric = (s:unknown): s is string => typeof s==="string" && /^[1-9]\d{0,15}$/.test(s) && Number.isSafeInteger(+s);
const validFileId = (s:unknown): s is string => typeof s==="string" && /^[\w-]{1,512}$/.test(s);
export function telegramReady(config:Config, bot:string) {
  return numeric(bot) && typeof config.botToken==="string" && /^\d{5,16}:[\w-]{20,128}$/.test(config.botToken)
    && config.botToken.split(":")[0]===bot && typeof config.webhookSecret==="string" &&
    /^[\w-]{32,256}$/.test(config.webhookSecret) && config.webhookSecret!==config.botToken.split(":")[1];
}
export function telegramAuth(config:Config, bot:string, header:unknown) {
  if (!telegramReady(config,bot) || typeof header!=="string" || !/^[\w-]{32,256}$/.test(header)) return false;
  const expected=Buffer.from(config.webhookSecret!);
  return header.length===expected.length && timingSafeEqual(expected,Buffer.from(header));
}
const formats:Record<string,[string,string]> = {
  "image/jpeg":["image","jpg"],"image/png":["image","png"],"video/mp4":["video","mp4"],
  "audio/mpeg":["audio","mp3"],"audio/ogg":["audio","ogg"],"audio/mp4":["audio","m4a"],
  "application/pdf":["file","pdf"]
};
export function telegramMime(mime:string) {return Object.hasOwn(formats,mime);}
export function telegramInbound(bot:string,channelAccountId:number,update:any) {
  const m=update?.message;
  if (!numeric(bot) || !Number.isSafeInteger(update?.update_id) || update.update_id<0 || !m || m.via_bot || m.sender_business_bot) return null;
  const kinds=["photo","audio","voice","document","video"].filter(k=>m[k]!=null);
  if (kinds.length>1 || m.animation || m.sticker || m.paid_media) return null;
  const kind=kinds[0];
  const input=telegramPrivateMessage(bot,kind ? {message:{...m,text:"[attachment]"}} : update);
  if (!input) return null;
  const metadata:Record<string,unknown>={telegramBot:bot,protectedContent:m.has_protected_content===true};
  let text=input.text;
  if (kind) {
    const f=kind==="photo" ? (Array.isArray(m.photo)?m.photo.at(-1):null) : m[kind];
    const mime=kind==="photo"?"image/jpeg":kind==="voice"?"audio/ogg":f?.mime_type;
    if (!validFileId(f?.file_id) || typeof mime!=="string" || !telegramMime(mime) ||
      (f.file_size!=null && (!Number.isSafeInteger(f.file_size)||f.file_size<=0||f.file_size>MAX))) return null;
    const [type,ext]=formats[mime];
    const name="telegram-"+m.message_id+"."+ext;
    metadata.telegramFile={fileId:f.file_id,bot,name,mime,type};
    metadata.attachments=[{url:"telegram:attachment",type,name,mimeType:mime}];
    text=typeof m.caption==="string" && m.caption.trim()?m.caption:"[attachment]";
  }
  return {channel:input.channel,channelAccountId,contact:{externalId:"tg:"+bot+":"+input.externalUserId,
    displayName:[m.from.first_name,m.from.last_name].filter(x=>typeof x==="string").join(" ").trim().slice(0,120)||null},
    message:{externalMessageId:input.externalMessageId,text,externalThreadId:input.externalThreadId,receivedAt:input.timestamp,metadata}};
}
export function telegramTarget(bot:string,thread:string|null,contact:string|null,config:Config){
  return telegramReady(config,bot)&&numeric(thread)&&contact==="tg:"+bot+":"+thread;
}
export function telegramFileMatches(file:Stored,bot:string){
  return !!file && file.bot===bot && validFileId(file.fileId) && telegramMime(file.mime)
    && formats[file.mime][0]===file.type && /^telegram-\d+\.\w+$/.test(file.name);
}
async function request(config:Config,method:string,body:FormData,transport:typeof fetch){
  const r=await transport("https://api.telegram.org/bot"+config.botToken+"/"+method,
    {method:"POST",body,redirect:"error",signal:AbortSignal.timeout(20000)});
  if (!r.ok) throw Error("unconfirmed");
  const data=await r.json();
  if (data?.ok!==true || !data.result) throw Error("unconfirmed");
  return data.result;
}
export function telegramQuote(externalId:unknown,bot:string,chat:string):number|null {
  if(typeof externalId!=="string")return null;
  try{
    const ref=JSON.parse(externalId);
    return Array.isArray(ref)&&ref.length===3&&ref[0]===bot&&ref[1]===Number(chat)&&
      Number.isSafeInteger(ref[2])&&ref[2]>0 ? ref[2] : null;
  }catch{return null}
}
export async function sendTelegram(config:Config,bot:string,chat:string,text:string,file:LocalMedia|null,
  existing:Stored|undefined,live:boolean,quote?:number,transport:typeof fetch=fetch){
  const failure={ok:false,simulated:false,error:"delivery_unconfirmed"};
  if (!telegramReady(config,bot)||!numeric(chat)||text.length>(file||existing?1024:4096)||
      (!file&&!existing&&!text.trim()) || (existing&&(!telegramFileMatches(existing,bot)||file)) ||
      (file&&(!telegramMime(file.mimeType)||!file.bytes.length||file.bytes.length>MAX))) return failure;
  if (!live) return {ok:true,simulated:true};
  try {
    const form=new FormData();form.set("chat_id",chat);
    if(quote) form.set("reply_parameters",JSON.stringify({message_id:quote,allow_sending_without_reply:false}));
    const mime=file?.mimeType??existing?.mime;
    let method="sendMessage";
    if (mime) {
      const field=mime.startsWith("image/")?"photo":mime==="video/mp4"?"video":mime==="audio/ogg"?"voice":
        mime.startsWith("audio/")?"audio":"document";
      method="send"+field[0].toUpperCase()+field.slice(1);
      if(file)form.set(field,new Blob([new Uint8Array(file.bytes)],{type:mime}),file.filename);
      else form.set(field,existing!.fileId);
      if(text)form.set("caption",text);
    }else form.set("text",text);
    const result=await request(config,method,form,transport);
    if(result.chat?.type!=="private"||String(result.chat.id)!==chat||!Number.isSafeInteger(result.message_id)||result.message_id<=0)return failure;
    return {ok:true,simulated:false,externalMessageId:JSON.stringify([bot,Number(chat),result.message_id])};
  }catch{return failure}
}
export async function downloadTelegram(config:Config,bot:string,file:Stored,transport:typeof fetch=fetch){
  if(!telegramReady(config,bot)||!telegramFileMatches(file,bot))throw Error("invalid_file");
  const form=new FormData();form.set("file_id",file.fileId);
  const result=await request(config,"getFile",form,transport);
  const path=result.file_path;
  if(result.file_id!==file.fileId||typeof path!=="string"||!/^([\w-]+\/)*[\w-]+\.[\w]+$/.test(path)||
    !Number.isSafeInteger(result.file_size)||result.file_size<=0||result.file_size>MAX)throw Error("invalid_file");
  const response=await transport("https://api.telegram.org/file/bot"+config.botToken+"/"+path,
    {redirect:"error",signal:AbortSignal.timeout(20000)});
  if(!response.ok||!response.body)throw Error("unavailable");
  const reader=response.body.getReader(),chunks:Buffer[]=[];
  let total=0;
  for(;;){
    const {value,done}=await reader.read();if(done)break;
    total+=value.length;
    if(total>result.file_size){await reader.cancel();throw Error("invalid_size")}
    chunks.push(Buffer.from(value));
  }
  if(total!==result.file_size)throw Error("incomplete");
  return Buffer.concat(chunks);
}
