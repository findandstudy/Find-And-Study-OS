import { z } from "zod";
import {
  DOCUMENT_AI_MAX_FILE_BYTES as MAX_FILE_BYTES, DOCUMENT_AI_MAX_FILES, DOCUMENT_AI_MAX_TOTAL_BYTES,
} from "@workspace/api-zod/student-registration";
export { DOCUMENT_AI_MAX_FILES, DOCUMENT_AI_MAX_TOTAL_BYTES };
import {
  consentedDocumentAiTargets, documentAiTargetSchema, DocumentAiFailure,
  mayTryApprovedDocumentAiFallback, type DocumentAiTarget, type documentAiPlan,
} from "./documentAiPolicy";

const MAX_RESPONSE_BYTES = 262_144;
const DEFAULT_ATTEMPT_TIMEOUT_MS = 40_000;
const MAX_ATTEMPT_TIMEOUT_MS = 90_000;
const mime = z.enum(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);
const blockSchema = z.discriminatedUnion("type", [
  z.object({ type:z.literal("text"), text:z.string().min(1).max(262_144) }).strict(),
  z.object({ type:z.enum(["document", "image"]), source:z.object({
    type:z.literal("base64"), media_type:mime, data:z.string().min(4).max(6_990_508),
  }).strict() }).strict(),
]);
export type DocumentAiBlock = z.infer<typeof blockSchema>;
type Plan = ReturnType<typeof documentAiPlan>;
export interface DocumentAiResult {
  text:string; provider:DocumentAiTarget["provider"]; model:string; connectionKey:string;
  usedFallback:boolean; promptTokens:number|null; completionTokens:number|null;
}

function validateBlocks(input:unknown):DocumentAiBlock[] {
  if(!Array.isArray(input)||input.length<1||input.length>20)throw new DocumentAiFailure("POLICY");
  const parsed=z.array(blockSchema).min(1).max(20).safeParse(input);
  if(!parsed.success)throw new DocumentAiFailure("POLICY");
  let files=0,total=0,textBytes=0;
  for(const block of parsed.data){
    if(block.type==="text"){textBytes+=Buffer.byteLength(block.text);if(textBytes>262_144)throw new DocumentAiFailure("POLICY");continue;}
    if(++files>DOCUMENT_AI_MAX_FILES)throw new DocumentAiFailure("POLICY");
    const source=block.source;
    if((block.type==="document")!==(source.media_type==="application/pdf") || source.data.length%4!==0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(source.data))throw new DocumentAiFailure("POLICY");
    const bytes=Buffer.from(source.data,"base64");
    if(bytes.toString("base64")!==source.data || bytes.length===0 || bytes.length>MAX_FILE_BYTES)throw new DocumentAiFailure("POLICY");
    const signature=source.media_type==="application/pdf" ? bytes.subarray(0,5).equals(Buffer.from("%PDF-"))
      :source.media_type==="image/png" ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      :source.media_type==="image/jpeg" ? bytes[0]===255&&bytes[1]===216&&bytes[2]===255
      :source.media_type==="image/gif" ? /^(GIF87a|GIF89a)$/.test(bytes.subarray(0,6).toString("ascii"))
      :bytes.subarray(0,4).toString("ascii")==="RIFF"&&bytes.subarray(8,12).toString("ascii")==="WEBP";
    if(!signature)throw new DocumentAiFailure("POLICY");
    total+=bytes.length;if(total>DOCUMENT_AI_MAX_TOTAL_BYTES)throw new DocumentAiFailure("POLICY");
  }
  if(textBytes>262_144)throw new DocumentAiFailure("POLICY");
  return parsed.data;
}

function requestFor(target:DocumentAiTarget,blocks:DocumentAiBlock[],maxTokens:number,apiKey:string):{url:string;headers:Record<string,string>;body:unknown}{
  if(target.provider==="anthropic")return {
    url:"https://api.anthropic.com/v1/messages",
    headers:{"content-type":"application/json","x-api-key":apiKey,"anthropic-version":"2023-06-01"},
    body:{model:target.model,max_tokens:maxTokens,messages:[{role:"user",content:blocks}]},
  };
  if(target.provider==="openai")return {
    url:"https://api.openai.com/v1/responses",
    headers:{"content-type":"application/json",Authorization:`Bearer ${apiKey}`},
    body:{model:target.model,max_output_tokens:maxTokens,store:false,input:[{role:"user",content:blocks.map(b=>b.type==="text"
      ?{type:"input_text",text:b.text}:b.type==="document"
      ?{type:"input_file",filename:"student-document.pdf",file_data:`data:${b.source.media_type};base64,${b.source.data}`}
      :{type:"input_image",image_url:`data:${b.source.media_type};base64,${b.source.data}`})}]},
  };
  return {
    url:`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.model)}:generateContent`,
    headers:{"content-type":"application/json","x-goog-api-key":apiKey},
    body:{contents:[{role:"user",parts:blocks.map(b=>b.type==="text"?{text:b.text}:{inlineData:{mimeType:b.source.media_type,data:b.source.data}})}],
      generationConfig:{maxOutputTokens:maxTokens,candidateCount:1}},
  };
}
const tokens=(n:unknown)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0?n:null;
function parseResult(target:DocumentAiTarget,body:any):Omit<DocumentAiResult,"usedFallback">{
  let text="",promptTokens:number|null=null,completionTokens:number|null=null;
  if(target.provider==="anthropic"){
    if(body?.stop_reason!=="end_turn"||!Array.isArray(body.content)||body.content.some((x:any)=>x?.type!=="text"))throw new DocumentAiFailure("OUTPUT");
    text=body.content.map((x:any)=>typeof x.text==="string"?x.text:"").join("\n");
    promptTokens=tokens(body.usage?.input_tokens);completionTokens=tokens(body.usage?.output_tokens);
  }else if(target.provider==="openai"){
    if(body?.status!=="completed"||!Array.isArray(body.output)||body.output.some((x:any)=>!["message","reasoning"].includes(x?.type)))throw new DocumentAiFailure("OUTPUT");
    const messages=body.output.filter((x:any)=>x.type==="message");
    if(messages.some((x:any)=>x.role!=="assistant"||!Array.isArray(x.content)||x.content.some((b:any)=>b?.type!=="output_text")))throw new DocumentAiFailure("OUTPUT");
    text=messages.flatMap((x:any)=>x.content).map((x:any)=>typeof x.text==="string"?x.text:"").join("\n");
    promptTokens=tokens(body.usage?.input_tokens);completionTokens=tokens(body.usage?.output_tokens);
  }else{
    if(body?.promptFeedback?.blockReason||!Array.isArray(body?.candidates)||body.candidates.length!==1)throw new DocumentAiFailure("OUTPUT");
    const candidate=body.candidates[0];
    if(candidate?.finishReason!=="STOP"||!Array.isArray(candidate.content?.parts)||candidate.content.parts.some((x:any)=>typeof x?.text!=="string"||Object.keys(x).some(k=>!["text","thought","thoughtSignature"].includes(k))))throw new DocumentAiFailure("OUTPUT");
    text=candidate.content.parts.filter((x:any)=>x.thought!==true).map((x:any)=>x.text).join("\n");
    promptTokens=tokens(body.usageMetadata?.promptTokenCount);completionTokens=tokens(body.usageMetadata?.candidatesTokenCount);
  }
  if(!text.trim()||Buffer.byteLength(text)>MAX_RESPONSE_BYTES)throw new DocumentAiFailure("OUTPUT");
  return {text,provider:target.provider,model:target.model,connectionKey:target.connectionKey,promptTokens,completionTokens};
}

/** Fixed hosts, no URL/file tools, no provider retries, no raw error payloads. */
async function send(target:DocumentAiTarget,blocks:DocumentAiBlock[],maxTokens:number,apiKey:string,signal:AbortSignal,fetcher:typeof fetch){
  const request=requestFor(target,blocks,maxTokens,apiKey);
  let response:Response;
  try {response=await fetcher(request.url,{method:"POST",redirect:"manual",headers:request.headers,body:JSON.stringify(request.body),signal});}
  catch {if(signal.aborted)throw new DocumentAiFailure(signal.reason?.name==="TimeoutError"?"TIMEOUT":"CANCELLED");throw new DocumentAiFailure("TRANSPORT");}
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw new DocumentAiFailure("HTTP",response.status);}
  if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??"")){await response.body?.cancel().catch(()=>{});throw new DocumentAiFailure("OUTPUT");}
  const reader=response.body?.getReader();if(!reader)throw new DocumentAiFailure("OUTPUT");
  const chunks:Uint8Array[]=[];let size=0;
  try {
    for(;;){
      const part=await reader.read();if(part.done)break;
      size+=part.value.length;if(size>MAX_RESPONSE_BYTES)throw new DocumentAiFailure("OUTPUT");chunks.push(part.value);
    }
  }catch(error){
    if(error instanceof DocumentAiFailure)throw error;
    if(signal.aborted)throw new DocumentAiFailure(signal.reason?.name==="TimeoutError"?"TIMEOUT":"CANCELLED");
    throw new DocumentAiFailure("TRANSPORT");
  }finally{await reader.cancel().catch(()=>{});}
  let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw new DocumentAiFailure("OUTPUT");}
  return parseResult(target,body);
}

/** Caller must revalidate current flow policy and consent before EVERY attempt. */
export async function runApprovedDocumentAi(input:{
  plan:Plan;consentHash?:string;blocks:unknown;maxTokens?:number;signal?:AbortSignal;
  attemptTimeoutMs?:number;
  authorizeAttempt:(target:DocumentAiTarget,policyHash:string)=>Promise<void>;
  loadApiKey:(target:DocumentAiTarget)=>Promise<string>;
  fetcher?:typeof fetch;
}):Promise<DocumentAiResult>{
  const blocks=validateBlocks(input.blocks),targets=consentedDocumentAiTargets(input.plan,input.consentHash);
  const maxTokens=z.number().int().min(256).max(32000).parse(input.maxTokens??2048);
  const attemptTimeoutMs=z.number().int().min(DEFAULT_ATTEMPT_TIMEOUT_MS).max(MAX_ATTEMPT_TIMEOUT_MS)
    .parse(input.attemptTimeoutMs??DEFAULT_ATTEMPT_TIMEOUT_MS);
  const total=AbortSignal.timeout(120_000);
  for(let i=0;i<targets.length;i++){
    const target=documentAiTargetSchema.parse(targets[i]);
    if(input.signal?.aborted||total.aborted)throw new DocumentAiFailure("CANCELLED");
    // Config/authority errors intentionally remain outside the retryable transport corridor.
    await input.authorizeAttempt(target,input.plan.hash);
    const apiKey=await input.loadApiKey(target);
    if(typeof apiKey!=="string"||!apiKey.trim()||apiKey.length>4096||/[\r\n]/.test(apiKey))throw new DocumentAiFailure("CONNECTION");
    await input.authorizeAttempt(target,input.plan.hash);
    const signals=[total,AbortSignal.timeout(attemptTimeoutMs),...(input.signal?[input.signal]:[])];
    const signal=AbortSignal.any(signals);
    if(signal.aborted)throw new DocumentAiFailure("CANCELLED");
    try{return {...await send(target,blocks,maxTokens,apiKey,signal,input.fetcher??fetch),usedFallback:i>0};}
    catch(error){if(signal.aborted&&(input.signal?.aborted||total.aborted))throw new DocumentAiFailure("CANCELLED");if(i===targets.length-1||!mayTryApprovedDocumentAiFallback(error))throw error;}
  }
  throw new DocumentAiFailure("POLICY");
}
