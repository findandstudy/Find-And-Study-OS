import { createHash } from "node:crypto";
import { db, integrationsTable, usersTable } from "@workspace/db";
import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import { decryptConfig, isEncrypted } from "./encryption";
import { getActiveExtractor, getExtractorById, type ExtractorScope } from "./aiExtractorService";
import { resolveWebsiteAiIntegration } from "./websiteAiIntegration";
import { documentAiPlan, documentAiTargetSchema, connectionMatchesProvider, DocumentAiFailure, type DocumentAiTarget } from "./documentAiPolicy";
import { runApprovedDocumentAi } from "./documentAiTransport";
import { isLiveIntegrationsEnabled } from "./inbox/liveMode";
import { validStagingMailMode } from "./stagingRuntime";
import { agencyMemberSwitches } from "./permissions";
import { getSession, SESSION_COOKIE } from "./replitAuth";
import { isStagingOnboardingDocumentAiEnabled } from "./universityOnboarding";

type ResolveInput={scope:ExtractorScope;preferredExtractorId?:number|null;connectionKey?:string;testExtractorId?:number;useConfiguredBuiltinProvider?:boolean;applicationReview?:true;verifiedEmbedSlug?:string};
const baseKey=(provider:string)=>provider==="anthropic"?"claude":provider;

export function isStagingApplicationDocumentAiEnabled(input: ResolveInput, env = process.env): boolean {
  if (input.applicationReview !== true || env.WORK_PIPELINES_ENV !== "staging" ||
    env.BASE_URL !== "https://staging.findandstudy.com" || env.ALLOW_LIVE_INTEGRATIONS !== "false" ||
    !validStagingMailMode(env) || env.BACKGROUND_JOBS_ENABLED !== "false") return false;
  if (input.scope === "embed") return !!input.verifiedEmbedSlug &&
    (env.STAGING_APPLICATION_DOCUMENT_AI_ENABLED === "true" || env.STAGING_EMBED_DOCUMENT_AI_SLUG === input.verifiedEmbedSlug);
  return env.STAGING_APPLICATION_DOCUMENT_AI_ENABLED === "true";
}

export function documentAiRequestSignal(req:Request,res:Response):AbortSignal{
  const controller=new AbortController();
  const abort=()=>controller.abort();
  const close=()=>{if(!res.writableEnded)abort();cleanup();};
  const cleanup=()=>{req.off("aborted",abort);res.off("close",close);res.off("finish",cleanup);};
  if(req.aborted||res.destroyed)abort();
  else{req.once("aborted",abort);res.once("close",close);res.once("finish",cleanup);}
  return controller.signal;
}

export async function assertDocumentAiActorCurrent(req:Request,normalAdmin=false):Promise<void>{
  if(!req.user?.isActive)throw new DocumentAiFailure("POLICY");
  const [current] = await db.select({
    id:usersTable.id, role:usersTable.role, isActive:usersTable.isActive, deletedAt:usersTable.deletedAt,
    branchId:usersTable.branchId, managingAgentId:usersTable.managingAgentId,
    permissions:usersTable.agentStaffPermissions, overrides:usersTable.permissionOverrides,
  }).from(usersTable).where(eq(usersTable.id,req.user.id));
  if (!current?.isActive || current.deletedAt || current.role !== req.user.role ||
      current.branchId !== (req.user.branchId ?? null) || current.managingAgentId !== (req.user.managingAgentId ?? null) ||
      (current.role === "agent_staff" && !agencyMemberSwitches(current.permissions,current.overrides).has("documents"))) {
    throw new DocumentAiFailure("POLICY");
  }
  if(normalAdmin){
    const sid=req.cookies?.[SESSION_COOKIE];
    if(!["admin","super_admin"].includes(current.role)||req.apiTokenAuth||req.headers.authorization!==undefined||typeof sid!=="string"||!/^[a-f0-9]{64}$/.test(sid))throw new DocumentAiFailure("POLICY");
    const session=await getSession(sid);
    if(!session||session.originalSid!==undefined||session.user.id!==current.id||session.user.role!==current.role)throw new DocumentAiFailure("POLICY");
  }
}

/** Re-read exact enabled connections for every attempt; disabled rows never fall back to env. */
export async function loadDocumentAiApiKey(target:DocumentAiTarget):Promise<string>{
  documentAiTargetSchema.parse(target);
  const [row]=await db.select().from(integrationsTable).where(eq(integrationsTable.key,target.connectionKey));
  if(row){
    if(!row.isEnabled)throw new DocumentAiFailure("CONNECTION");
    const config=decryptConfig(row.config as Record<string,string>);
    if(typeof config.apiKey!=="string"||!config.apiKey.trim()||isEncrypted(config.apiKey))throw new DocumentAiFailure("CONNECTION");
    return config.apiKey.trim();
  }
  // Existing base Claude env configuration is retained, but cannot configure backups.
  if(target.provider==="anthropic"&&target.connectionKey==="claude"&&process.env.ANTHROPIC_API_KEY?.trim())return process.env.ANTHROPIC_API_KEY.trim();
  throw new DocumentAiFailure("CONNECTION");
}

export async function resolveDocumentAiPlan(input:ResolveInput){
  const extractor=input.testExtractorId?await getExtractorById(input.testExtractorId):await getActiveExtractor(input.scope,input.preferredExtractorId,true);
  if(!extractor)throw new DocumentAiFailure("POLICY");
  const rules=extractor.rules as typeof extractor.rules&{documentAiConnectionKey?:string;documentAiFallbacks?:unknown};
  let provider=extractor.provider,key=input.connectionKey??rules.documentAiConnectionKey??baseKey(provider),model=extractor.model;
  // The existing widget connection also serves its Claude chatbot. A newly
  // selected non-Claude document extractor uses its own approved connection;
  // the chatbot setting is never rewritten or used as cross-provider fallback.
  if(input.scope==="embed"&&provider!=="anthropic"&&input.connectionKey&&connectionMatchesProvider("anthropic",input.connectionKey))key=rules.documentAiConnectionKey??baseKey(provider);
  let legacyGeneration="";
  const stagingApplicationDefault = isStagingApplicationDocumentAiEnabled(input) &&
    (!input.connectionKey || input.connectionKey === "claude");
  if(extractor.id===0&&(input.scope==="student_intake"||input.useConfiguredBuiltinProvider||stagingApplicationDefault)){
    const config=await resolveWebsiteAiIntegration();
    if(!config)throw new DocumentAiFailure("CONNECTION");
    provider=config.provider;key=baseKey(provider);model=config.model||(provider==="openai"?"gpt-4.1":"claude-sonnet-4-6");
    // Credential rotation and disable are revalidated separately before each attempt.
    legacyGeneration=provider+":"+model;
  }else if(extractor.id===0){
    const [row]=await db.select({isEnabled:integrationsTable.isEnabled,config:integrationsTable.config,updatedAt:integrationsTable.updatedAt}).from(integrationsTable).where(eq(integrationsTable.key,key));
    if(row?.isEnabled){
      const config=decryptConfig(row.config as Record<string,string>);
      if(typeof config.model==="string"&&config.model.trim())model=config.model.trim();
      legacyGeneration=row.updatedAt.toISOString();
    }
  }
  const primary=documentAiTargetSchema.parse({provider,connectionKey:key,model});
  const generation=createHash("sha256").update(JSON.stringify({id:extractor.id,testOnly:!!input.testExtractorId,updatedAt:extractor.updatedAt,provider,model,rules,fields:extractor.fields,scopes:extractor.scopes,systemPrompt:extractor.systemPrompt,systemPromptByLang:extractor.systemPromptByLang,legacyGeneration})).digest("hex");
  const plan=documentAiPlan({primary,scope:input.scope,generation,policy:extractor.id===0?undefined:rules.documentAiFallbacks});
  return {plan,extractor};
}

export async function executeDocumentAi(input:ResolveInput&{
  plan:Awaited<ReturnType<typeof resolveDocumentAiPlan>>["plan"];blocks:unknown;maxTokens?:number;consentHash?:string;
  attemptTimeoutMs?:number;
  authorize:()=>Promise<void>;signal?:AbortSignal;syntheticAllowed?:()=>boolean;purpose?:"university-onboarding";
}){
  return runApprovedDocumentAi({plan:input.plan,blocks:input.blocks,maxTokens:input.maxTokens,consentHash:input.consentHash,
    signal:input.signal,attemptTimeoutMs:input.attemptTimeoutMs,
    loadApiKey:loadDocumentAiApiKey,
    authorizeAttempt:async(target)=>{
      const stagingOnboarding=input.purpose==="university-onboarding"&&input.scope==="staff"&&isStagingOnboardingDocumentAiEnabled(process.env);
      const stagingApplication = !!input.consentHash && isStagingApplicationDocumentAiEnabled(input);
      if(!isLiveIntegrationsEnabled()&&!stagingOnboarding&&!stagingApplication&&!input.syntheticAllowed?.())throw new DocumentAiFailure("POLICY");
      await input.authorize();
      const current=await resolveDocumentAiPlan(input);
      if(current.plan.hash!==input.plan.hash)throw new DocumentAiFailure("POLICY");
      const [connection]=await db.select({isEnabled:integrationsTable.isEnabled}).from(integrationsTable).where(eq(integrationsTable.key,target.connectionKey));
      if(connection&&!connection.isEnabled)throw new DocumentAiFailure("CONNECTION");
    },
  });
}
