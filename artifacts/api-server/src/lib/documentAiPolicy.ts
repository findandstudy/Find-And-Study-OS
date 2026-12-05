import { createHash } from "node:crypto";
import { z } from "zod";

export const DOCUMENT_AI_PROVIDERS = ["anthropic", "openai", "gemini"] as const;
export const DOCUMENT_AI_SCOPES = ["public_apply", "embed", "staff", "agent", "student_intake"] as const;
export type DocumentAiProvider = typeof DOCUMENT_AI_PROVIDERS[number];
export type DocumentAiScope = typeof DOCUMENT_AI_SCOPES[number];
const modelId = z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const connectionKey = z.string().trim().min(1).max(80).regex(/^(?:claude|openai|gemini|(?:claude|anthropic|openai|gemini):[a-z0-9][a-z0-9_-]{0,63})$/);
export const documentAiTargetSchema = z.object({provider:z.enum(DOCUMENT_AI_PROVIDERS),connectionKey,model:modelId}).strict()
  .refine(value=>connectionMatchesProvider(value.provider,value.connectionKey),"Connection and provider must match");
export type DocumentAiTarget = z.infer<typeof documentAiTargetSchema>;
export function connectionMatchesProvider(provider:DocumentAiProvider,key:string):boolean {
 return provider === "anthropic" ? key === "claude" || /^(?:claude|anthropic):/.test(key)
   : key === provider || key.startsWith(provider+":");
}
const scopes = z.array(z.enum(DOCUMENT_AI_SCOPES)).min(1).max(DOCUMENT_AI_SCOPES.length)
  .refine(values=>new Set(values).size===values.length,"Duplicate scopes");
export const documentAiFallbackInputSchema = z.object({provider:z.enum(DOCUMENT_AI_PROVIDERS),connectionKey,model:modelId,scopes}).strict()
  .refine(value=>connectionMatchesProvider(value.provider,value.connectionKey),"Connection and provider must match");
export const documentAiFallbackApprovalSchema = documentAiFallbackInputSchema.safeExtend({
 approvedBy:z.number().int().positive(), approvedAt:z.string().datetime(),
}).strict();
export const documentAiFallbackPolicySchema = z.object({schemaVersion:z.literal(1),fallbacks:z.array(documentAiFallbackApprovalSchema).max(2)})
 .strict().refine(policy=>new Set(policy.fallbacks.map(item=>[item.provider,item.connectionKey,item.model].join("|"))).size===policy.fallbacks.length,"Duplicate connections");
export type DocumentAiFallbackPolicy = z.infer<typeof documentAiFallbackPolicySchema>;
export const EMPTY_DOCUMENT_AI_FALLBACK_POLICY:DocumentAiFallbackPolicy={schemaVersion:1,fallbacks:[]};

/** Only server-resolved/stored approval receipts enter this function; an API key is not approval. */
export function documentAiPlan(input:{primary:DocumentAiTarget;scope:DocumentAiScope;policy:unknown;generation:string;now?:number}) {
 const primary=documentAiTargetSchema.parse(input.primary),scope=z.enum(DOCUMENT_AI_SCOPES).parse(input.scope);
 const policy=documentAiFallbackPolicySchema.parse(input.policy ?? {schemaVersion:1,fallbacks:[]});
 const generation=z.string().min(1).max(300).parse(input.generation),now=input.now??Date.now();
 if(!Number.isFinite(now))throw new Error("AI_PROVIDER_APPROVAL_INVALID");
 if(policy.fallbacks.some(item=>item.provider===primary.provider&&item.connectionKey===primary.connectionKey&&item.model===primary.model))throw new Error("AI_PROVIDER_APPROVAL_INVALID");
 if(policy.fallbacks.some(item=>Date.parse(item.approvedAt)>now+60_000))throw new Error("AI_PROVIDER_APPROVAL_INVALID");
 const fallbacks=policy.fallbacks.filter(item=>item.scopes.includes(scope))
   .map(({provider,connectionKey,model})=>({provider,connectionKey,model}));
 const targets=[primary,...fallbacks];
 const hash=createHash("sha256").update(JSON.stringify({schemaVersion:1,scope,generation,primary,policy})).digest("hex");
 return Object.freeze({schemaVersion:1 as const,scope,hash,targets:Object.freeze(targets.map(target=>Object.freeze(target)))});
}

/** Older clients retain their configured primary; they cannot authorize a new fallback. */
export function consentedDocumentAiTargets(plan:ReturnType<typeof documentAiPlan>,consentHash?:string):DocumentAiTarget[] {
 if(consentHash===undefined)return [{...plan.targets[0]}];
 if(!/^[a-f0-9]{64}$/.test(consentHash)||consentHash!==plan.hash)throw new Error("AI_PROVIDER_POLICY_REFRESH_REQUIRED");
 return plan.targets.map(target=>({...target}));
}

export class DocumentAiFailure extends Error {
 constructor(public readonly code:"TRANSPORT"|"TIMEOUT"|"HTTP"|"POLICY"|"OUTPUT"|"CONNECTION"|"CANCELLED",public readonly status?:number) {
  super("AI_DOCUMENT_UNAVAILABLE");this.name="DocumentAiFailure";
 }
}
export function mayTryApprovedDocumentAiFallback(error:unknown):boolean {
 return error instanceof DocumentAiFailure && (error.code==="TRANSPORT"||error.code==="TIMEOUT"||error.code==="HTTP"&&
  (error.status===408||error.status===429||Number.isInteger(error.status)&&error.status!>=500&&error.status!<=599));
}
