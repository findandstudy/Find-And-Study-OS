import { META_API_VERSION } from "./channels/meta-shared";
import { isLiveIntegrationsEnabled } from "./liveMode";
import type { WhatsAppConfig } from "./channels/whatsapp";

type Template = { name:string; language:string; bodyText:string; variableCount:number };
type Row = Record<string,unknown>;

type Extras={header?:string;footer?:string;replies?:string[]};
export function directPreview(text:string,{header,footer,replies=[]}:Extras){
  const valid=(s:unknown,n:number)=>typeof s==="string" && !!s.trim() && s===s.trim() &&
    s.length<=n && !/[{}\r\n\u0000-\u001f⟦⟧]/.test(s);
  if(typeof text!=="string" || /[⟦⟧]/.test(text) || (header!==undefined && !valid(header,60)) ||
    (footer!==undefined && !valid(footer,60)) || !Array.isArray(replies) || replies.length>3 ||
    !replies.every(v=>valid(v,25)) || new Set(replies.map(v=>v.toLowerCase())).size!==replies.length)return null;
  return [header && "⟦Header⟧ "+header,text,footer && "⟦Footer⟧ "+footer,...replies.map(v=>"⟦Reply⟧ "+v)].filter(Boolean).join("\n");
}
function bodyTemplate(row:Row):Template[] {
  if (row.status !== "APPROVED" || typeof row.name !== "string" || !row.name ||
      typeof row.language !== "string" || !row.language ||
      !Array.isArray(row.components) || !row.components.length) return [];
  const types=row.components.map(c=>c?.type);
  if(new Set(types).size!==types.length || types.some(k=>!["HEADER","BODY","FOOTER","BUTTONS"].includes(k)))return [];
  const component=(key:string)=>(row.components as any[])[types.indexOf(key)];
  const body = component("BODY"), header=component("HEADER"), footer=component("FOOTER"), buttons=component("BUTTONS");
  if((header && (header.format!=="TEXT" || !header.text)) || (footer && !footer.text) ||
    (buttons && (!Array.isArray(buttons.buttons)||!buttons.buttons.length||buttons.buttons.some((b:any)=>b?.type!=="QUICK_REPLY"))))return [];
  if (body?.type !== "BODY" || typeof body.text !== "string" || !body.text.trim()) return [];
  const text:string = body.text;
  const ids = new Set(Array.from(text.matchAll(/\{\{([1-9]\d*)\}\}/g), m=>Number(m[1])));
  if (/[{}]/.test(text.replace(/\{\{[1-9]\d*\}\}/g,"")) ||
      [...ids].some(i=>i>ids.size)) return [];
  const preview=directPreview(text,{header:header?.text,footer:footer?.text,replies:buttons?.buttons.map((b:any)=>b.text)});
  return preview?[{name:row.name, language:row.language, bodyText:preview, variableCount:ids.size}]:[];
}

export function exactTemplate(rows:Template[], local:{externalTemplateName:string|null;language:string|null;content:string}) {
  const matches=rows.filter(t=>t.name===local.externalTemplateName && t.language===local.language);
  return matches.length===1 && matches[0].bodyText===local.content ? matches[0] : null;
}

// Only read the account's own directory. Never follow provider-supplied URLs.
export async function directTemplates(config:WhatsAppConfig, phone:string):Promise<Template[]|null> {
  const rows=await directory(config,phone);
  return rows && rows.flatMap(bodyTemplate);
}

async function directory(config:WhatsAppConfig,phone:string):Promise<Row[]|null>{
  const {businessAccountId,phoneNumberId,accessToken}=config;
  if(!isLiveIntegrationsEnabled() || !accessToken || !businessAccountId || !/^\d+$/.test(businessAccountId)
      || !/^\d+$/.test(phone) || phoneNumberId!==phone) return null;
  try {
    const signal=AbortSignal.timeout(12000);
    async function pages(edge:"phone_numbers"|"message_templates") {
      const rows:Row[]=[];
      const url=new URL("https://graph.facebook.com/"+META_API_VERSION+"/"+businessAccountId+"/"+edge);
      url.searchParams.set("fields",edge==="phone_numbers"?"id":"id,name,language,status,components,category");
      url.searchParams.set("limit","100");
      const seen=new Set<string>();
      for(let n=0;n<10;n++){
        const response=await fetch(url.toString(),{signal,redirect:"error",headers:{Authorization:"Bearer "+accessToken}});
        if(!response.ok) throw Error("unavailable");
        const page=await response.json();
        if(page?.error || !Array.isArray(page?.data)) throw Error("invalid");
        rows.push(...page.data);
        if(!page.paging?.next) return rows;
        const cursor=page.paging.cursors?.after;
        if(typeof cursor!=="string" || !cursor || seen.has(cursor)) throw Error("incomplete");
        seen.add(cursor);
        url.searchParams.set("after",cursor);
      }
      throw Error("incomplete");
    }
    if(!(await pages("phone_numbers")).some(row=>row.id===phone)) return null;
    return await pages("message_templates");
  } catch { return null; }
}

export async function catalog(config:WhatsAppConfig,phone:string){
  const rows=await directory(config,phone);
  if(!rows)return null;
  return rows.flatMap(row=>{
    const [entry]=bodyTemplate({...row,status:"APPROVED"});
    if(!entry || typeof row.id!=="string" || !/^\d+$/.test(row.id) || typeof row.status!=="string")return [];
    return [{...entry,id:row.id,status:row.status,category:String(row.category??"UTILITY").toLowerCase()}];
  });
}

type Change=Extras & {name:string;language:string} & (
  {method:"DELETE";id:string} | {method:"POST";body:string;examples:string[];category:string}
);
export async function manageDirect(config:WhatsAppConfig,phone:string,change:Change,authorize:()=>Promise<boolean>){
  if(!/^[a-z0-9_]{1,512}$/.test(change.name)||!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(change.language))return false;
  const rows=await catalog(config,phone);
  if(!rows || !isLiveIntegrationsEnabled())return false;
  const exact=rows.filter(t=>t.name===change.name&&t.language===change.language);
  const url=new URL("https://graph.facebook.com/"+META_API_VERSION+"/"+config.businessAccountId+"/message_templates");
  let body:string|undefined;
  if(change.method==="DELETE"){
    if(exact.length!==1 || exact[0].id!==change.id)return false;
    url.searchParams.set("name",change.name);
    url.searchParams.set("hsm_id",change.id);
  }else{
    const [parsed]=bodyTemplate({...change,status:"APPROVED",components:[{type:"BODY",text:change.body}]});
    if(!directPreview(change.body,change)||exact.length||!parsed||parsed.variableCount!==change.examples.length ||
      !["utility","marketing"].includes(change.category))return false;
    body=JSON.stringify({name:change.name,language:change.language,category:change.category.toUpperCase(),
      components:[
        ...(change.header?[{type:"HEADER",format:"TEXT",text:change.header}]:[]),
        {type:"BODY",text:change.body,...(change.examples.length?{example:{body_text:[change.examples]}}:{})},
        ...(change.footer?[{type:"FOOTER",text:change.footer}]:[]),
        ...(change.replies?.length?[{type:"BUTTONS",buttons:change.replies.map(text=>({type:"QUICK_REPLY",text}))}]:[])
      ]});
  }
  try{
    if (!await authorize() || !isLiveIntegrationsEnabled()) return false;
    const response=await fetch(url.toString(),{method:change.method,redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{Authorization:"Bearer "+config.accessToken,"Content-Type":"application/json"},body});
    if(!response.ok)return false;
    const result=await response.json();
    if(result?.error)return false;
    return change.method==="DELETE"?result?.success===true:
      typeof result?.id==="string"&&/^\d+$/.test(result.id)&&typeof result.status==="string";
  }catch{return false}
}
