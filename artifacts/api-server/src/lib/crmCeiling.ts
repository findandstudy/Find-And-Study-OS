// The package is a signed upper bound, never a replacement for a live grant or an object check.
// The staging issuer is offline. No private key is present in the API image.
import { createHash, createPublicKey, verify } from "node:crypto";
import { db, usersTable, getAllPermissions } from "@workspace/db";
import { sql } from "drizzle-orm";
import { canonicalJson } from "./jsonCanonical";
import { isAgentRole, isStaffRole } from "./roles";
import { ADMIN_MFA_ORIGIN, adminMfaStagingAvailable } from "./adminMfaPolicy";
import { agencyMemberSwitches, applyPermissionOverrides, defaultRoleGrants } from "./permissions";

type Tx = Pick<Parameters<Parameters<typeof db.transaction>[0]>[0], "execute">;
type User = Pick<typeof usersTable.$inferSelect,"id"|"role"|"branchId"|"managingAgentId"|"permissionOverrides"|"agentStaffPermissions">;
export const tenant = "01a1c851-cdc5-7a1c-b716-f46b6636d426";
export const organization = "01a1c851-cdc5-7a1c-b716-f46b6636d427";
const publicKey = createPublicKey({ format: "der", type: "spki",
  key: Buffer.from("MCowBQYDK2VwAyEARg95YnT8C7hAN/u7P+VR7hk/6hSlBE/2LwkhNLKpV7Y=", "base64") });
const catalog = new Set(getAllPermissions());
export function crmKeys(user: User, permissions: unknown) {
  const raw = permissions === undefined ? defaultRoleGrants(user.role) : permissions;
  const live = applyPermissionOverrides(user.role === "super_admin" ? [...catalog] :
    Array.isArray(raw) ? raw : [],user.permissionOverrides as Record<string,boolean> | null);
  const grants = [...live].filter(k => catalog.has(k)).sort();
  const switches = user.role === "agent_staff"
    ? [...agencyMemberSwitches(user.agentStaffPermissions,user.permissionOverrides)].sort() : [];
  return {grants,switches};
}

export type CrmScope = {kind:"BRANCH"|"CENTRAL"|"STUDENT_SELF"|"AGENCY"; branches:number[];
  subject:number; parent:number|null};
export type CrmCeiling = {
  kind:"crm_ceiling_v1"; tenant:string; organization:string; principal:string; packageId:string;
  user:number; role:string; branch:number|null; managingAgent:number|null; scope:CrmScope;
  membership:string|null; assignment:string|null; grants:string[]; switches:string[];
};
export function packageKey(principal:string) { return "crm.ceiling.p"+principal.replace(/-/g,""); }
export function packageCapabilities(body: CrmCeiling) {
  // Explicit non-delegable CRM keys, disjoint from institution and automation capabilities.
  return [...body.grants.map(k => "crm.limit.p_"+Buffer.from(k).toString("hex")),
    ...body.switches.map(k => "crm.limit.s_"+Buffer.from(k).toString("hex"))].sort();
}
export function packageBytes(body: CrmCeiling) { return Buffer.from(canonicalJson(body)); }
export function packageDigest(body: CrmCeiling) { return createHash("sha256").update(packageBytes(body)).digest("hex"); }
export function signedPackage(body: CrmCeiling, signature:string) {
  return typeof signature==="string" && /^[A-Za-z0-9_-]{86}$/.test(signature) &&
    verify(null,packageBytes(body),publicKey,Buffer.from(signature,"base64url"));
}

export async function currentCrmScope(tx:Tx, user:User):Promise<CrmScope|null> {
  const id=user.id;
  if (isStaffRole(user.role)) {
    if (user.managingAgentId!==null) return null;
    if (user.role==="super_admin" && !user.branchId) return {kind:"CENTRAL",subject:id,branches:[],parent:null};
    if (!user.branchId) return null;
    const row=await tx.execute(sql`select id from branches where id=${user.branchId} and archived_at is null for share`);
    return row.rows.length===1 ? {kind:"BRANCH",subject:id,branches:[user.branchId],parent:null} : null;
  }
  if (user.role==="student" && user.managingAgentId===null) {
    const rows=await tx.execute<{id:number; branch_id:number}>(sql`select s.id, s.branch_id from students s
      join branches b on b.id=s.branch_id and b.archived_at is null
      where s.user_id=${id} and s.deleted_at is null for share of s,b`);
    const student=rows.rows[0];
    return student && rows.rows.length===1 && (!user.branchId || user.branchId===student.branch_id)
      ? {kind:"STUDENT_SELF",subject:student.id,branches:[student.branch_id],parent:null} : null;
  }
  if (!isAgentRole(user.role)) return null;
  const member=user.role==="agent_staff";
  if (member!==!!user.managingAgentId) return null;
  const agencies=await tx.execute<{id:number; parent:number|null; branch:number}>(sql`
    select a.id,a.parent_agent_id as parent,b.id as branch from agents a
      join agent_branches l on l.agent_id=a.id join branches b on b.id=l.branch_id and b.archived_at is null
      where ${member ? sql`a.id=${user.managingAgentId}` : sql`a.user_id=${id}`}
        and a.deleted_at is null and a.status='active' and a.access_tier='full'
        and (a.parent_agent_id is null or exists (
          select 1 from agents p join agent_branches pl on pl.agent_id=p.id and pl.branch_id=b.id
          where p.id=a.parent_agent_id and p.parent_agent_id is null and p.deleted_at is null
            and p.status='active' and p.access_tier='full' for share of p,pl))
      order by b.id for share of a,l,b`);
  const first=agencies.rows[0];
  if (!first || agencies.rows.some(row=>row.id!==first.id || (user.branchId && user.branchId!==row.branch)) ||
      (!member && (user.role==="sub_agent")!==!!first.parent)) return null;
  return {kind:"AGENCY",subject:first.id,parent:first.parent,branches:agencies.rows.map(r=>r.branch)};
}

// Pin the target at startup alongside the DB pool. A later environment
// mutation cannot disable checks or redirect a pool to another tenant.
const stagingDatabase = new URL(process.env.DATABASE_URL!).pathname === "/fasos_staging";
const enforce = stagingDatabase || process.env.APP_BASE_URL === ADMIN_MFA_ORIGIN ||
  process.env.BASE_URL === ADMIN_MFA_ORIGIN || process.env.RELEASE_ID?.startsWith("staging-") === true;
export function crmRequired() { return enforce; }

export async function readCrmCeiling(tx:Tx,user:User) {
  const result=await tx.execute<{context:string|null}>(sql`select current_setting('app.tenant_id',true) as context`);
  const previous=result.rows[0]?.context;
  if (previous && previous!==tenant) return null;
  await tx.execute(sql`select set_config('app.tenant_id',${tenant},true)`);
  const row=await loadBoundCeiling(tx,user);
  await tx.execute(sql`select set_config('app.tenant_id',${previous || ""},true)`);
  return row;
}

async function loadBoundCeiling(tx:Tx,user:User, movedSelf=false) {
  const result=await tx.execute<{principal:string; package_id:string; scope:string; checksum:string;
    payload:{body:CrmCeiling;signature:string}}>(sql`
    select p.id as principal,v.id as package_id,v.default_scope_type as scope,v.checksum,v.constraint_document as payload
      from principals p
      join users u on u.id=p.legacy_user_id and u.is_active and u.deleted_at is null
        and u.role=${user.role} and u.branch_id is not distinct from ${user.branchId}
        and u.managing_agent_id is not distinct from ${user.managingAgentId}
      join role_definitions d on d.key='crm.ceiling.p'||replace(p.id::text,'-','') and d.status='ACTIVE'
        and d.principal_type='HUMAN' and d.version=1
      join role_package_versions v on v.role_definition_id=d.id and v.status='ACTIVE' and v.version_number=1
        and v.effective_at<=now() and (v.deprecated_at is null or v.deprecated_at>now())
      join tenants t on t.id=${tenant} and t.status='ACTIVE' and t.version=1 and t.policy_version=1
      join organizations o on o.tenant_id=t.id and o.id=${organization} and o.status='ACTIVE' and o.version=1
      where p.legacy_user_id=${user.id} and p.status='ACTIVE' and p.risk_state='NORMAL' and p.principal_type='HUMAN'
      for share of p,d,v,t,o,u`);
  const row=result.rows[0];
  if (result.rows.length!==1 || !row?.payload?.body) return null;
  const {body,signature}=row.payload;
  if (body.kind!=="crm_ceiling_v1" || body.packageId!==row.package_id || body.principal!==row.principal ||
      body.tenant!==tenant || body.organization!==organization || body.user!==user.id || body.role!==user.role ||
      (!movedSelf && body.branch!==user.branchId) || body.managingAgent!==user.managingAgentId ||
      !signedPackage(body,signature) || row.checksum!==packageDigest(body)) return null;
  const scope=await currentCrmScope(tx,user);
  if (!scope) return null;
  if (movedSelf) {
    if (user.role!=="student" || scope.kind!=="STUDENT_SELF" || body.scope.kind!=="STUDENT_SELF" ||
        body.scope.subject!==scope.subject || body.scope.branches.length!==1 ||
        (body.scope.branches[0]===scope.branches[0] && body.branch===user.branchId)) return null;
  } else if (canonicalJson(scope)!==canonicalJson(body.scope)) return null;
  if (scope.branches.length) {
    const links=await tx.execute(sql`select legacy_branch_id from tenant_organization_legacy_branches
      where tenant_id=${tenant} and organization_id=${organization}
        and legacy_branch_id in (${sql.join(scope.branches.map(id=>sql`${id}`),sql`,`)}) for share`);
    if (links.rows.length!==scope.branches.length) return null;
  }
  if (row.scope!==(scope.kind==="BRANCH" ? "LEGACY_BRANCH":"ORGANIZATION")) return null;
  if (scope.kind==="BRANCH" || (scope.kind==="CENTRAL" && body.assignment!==null)) {
    if (!body.assignment || !body.membership) return null;
    // GRANT receipts are append-only. A locking read would require an UPDATE
    // policy on the receipt and hide it under FORCE RLS. Lock the revocable rows.
    const grant=await tx.execute(sql`select a.id from access_assignments a
      join memberships m on m.id=a.membership_id and m.tenant_id=a.tenant_id
      join authorization_change_receipts r on r.id=a.grant_receipt_id and r.tenant_id=a.tenant_id
        and r.resource_id=a.id and r.receipt_type='GRANT' and r.evidence->>'checksum'=${row.checksum}
      where a.id=${body.assignment} and a.role_package_version_id=${body.packageId} and a.tenant_id=${tenant}
        and a.scope_type=${row.scope} and a.status='ACTIVE' and a.version=1 and a.organization_id=${organization}
        and a.legacy_branch_id is not distinct from ${user.branchId} and a.valid_from<=now()
        and (a.valid_until is null or a.valid_until>now()) and a.constraint_document->>'checksum'=${row.checksum}
        and m.id=${body.membership} and m.principal_id=${body.principal} and m.status='ACTIVE' and m.version=1
        and m.organization_id=${organization} and m.legacy_branch_id is not distinct from ${user.branchId}
        and m.valid_from<=now() and (m.valid_until is null or m.valid_until>now()) for share of a,m`);
    if (grant.rows.length!==1) return null;
  } else {
    if (body.assignment || body.membership) return null;
    const receipt=await tx.execute(sql`select id from authorization_change_receipts
      where tenant_id=${tenant} and receipt_type='GRANT' and resource_type='relationship_ceiling'
        and resource_id=${body.packageId} and evidence->>'checksum'=${row.checksum} and evidence->>'purpose'=${scope.kind}`);
    if (receipt.rows.length!==1) return null;
  }
  const keys=await tx.execute<{key:string}>(sql`
    select c.key from role_package_capabilities pc join capability_definitions c on c.key=pc.capability_key
    where pc.role_package_version_id=${body.packageId} and pc.effect='ALLOW' and c.status='ACTIVE'
      and c.version=1 and not c.delegable for share of pc,c`);
  if (canonicalJson(keys.rows.map(k=>k.key).sort())!==canonicalJson(packageCapabilities(body))) return null;
  return body;
}

// Waiting for enrollment never opens the general student router. Serve only
// the exact, read-only session and self projections from verified DB rows.
export function pendingSelfRoute(method:string,path:string,delegated:boolean) {
  return !delegated && method==="GET" && (path==="/api/auth/me" || path==="/api/students/me");
}

export async function pendingStudentProfile(tx:Tx,user:User) {
  if (user.role!=="student" || user.managingAgentId!=null) return null;
  const context=await tx.execute<{previous:string|null}>(sql`select current_setting('app.tenant_id',true) as previous`);
  const previous=context.rows[0]?.previous;
  if (previous && previous!==tenant) return null;
  await tx.execute(sql`select set_config('app.tenant_id',${tenant},true)`);
  const result=await tx.execute<{id:number; firstName:string; lastName:string; email:string; phone:string|null;
    nationality:string|null; status:string}>(sql`
    select s.id,s.first_name as "firstName",s.last_name as "lastName",s.email,s.phone,s.nationality,s.status
    from students s join users u on u.id=s.user_id
      join branches b on b.id=s.branch_id and b.archived_at is null
      join tenant_organization_legacy_branches l on l.legacy_branch_id=b.id and l.tenant_id=${tenant}
      join organizations o on o.id=l.organization_id and o.tenant_id=l.tenant_id and o.id=${organization} and o.status='ACTIVE'
      join tenants t on t.id=l.tenant_id and t.status='ACTIVE' and t.policy_version=1
    where s.user_id=${user.id} and u.role='student' and u.is_active and u.email_verified and u.deleted_at is null
      and u.activation_pending is not true and u.managing_agent_id is null
      and u.branch_id is not distinct from ${user.branchId} and (u.branch_id is null or u.branch_id=s.branch_id)
      and s.deleted_at is null and (s.status='active' or (
        u.created_from_source='student_registration' and s.status='done' and exists (
          select 1 from leads l join applications a on a.lead_id=l.id and a.student_id=s.id
          where l.id=s.origin_lead_id and l.converted_student_id=s.id and l.branch_id=s.branch_id
            and a.branch_id=s.branch_id and l.source='student_registration' and l.deleted_at is null and a.deleted_at is null
        ))) and length(trim(s.email))>0 and lower(trim(s.email))=lower(trim(u.email))
      and not exists(select 1 from students other where other.user_id=u.id and other.deleted_at is null and other.id<>s.id)
    for share of u,s,b,l,t,o`);
  let profile=result.rows.length===1 ? result.rows[0] : null;
  if (profile) {
    const prior=await tx.execute(sql`select 1 from principals where legacy_user_id=${user.id}
      union all select 1 from role_package_versions where constraint_document->'body'->>'kind'='crm_ceiling_v1'
        and constraint_document->'body'->>'user'=${String(user.id)} limit 1`);
    if (prior.rows.length && !await loadBoundCeiling(tx,user,true)) profile=null;
  }
  await tx.execute(sql`select set_config('app.tenant_id',${previous||""},true)`);
  return profile;
}

export async function pendingSelf(user:User) {
  if (!crmRequired() || !adminMfaStagingAvailable() || user.role!=="student") return null;
  return db.transaction(tx=>pendingStudentProfile(tx,user),{isolationLevel:"repeatable read"});
}

export class CrmApprovalRequired extends Error {
  readonly status = 403;
}

export type LoginAccess = {
  accessMode: "approved" | "self_read_only" | "verify_email" | "institution" | "registration";
  registration?: { programId: number | null; programName: string | null; universityName: string | null };
  permissions: string[];
  agentStaffPermissions: string[];
};

// A verified candidate has one server-created lead. Never resolve ownership
// from a contact address or accept an applicant identifier from the client.
export function registrationLeadId(source: string | null) {
  const match = /^student_registration:([1-9]\d{0,9})$/.exec(source ?? "");
  return match && Number(match[1]) <= 2147483647 ? Number(match[1]) : null;
}

// Shared by a first public submission and an existing candidate session.
// This read grants no actor rights or access to existing dossiers.
export async function registrationBranchAllowed(tx:Tx,user:User & {deletedAt?:Date|null}) {
  if (!user.branchId || user.role !== "student" || user.managingAgentId!=null || user.deletedAt) return false;
  if (crmRequired()) {
    if (!adminMfaStagingAvailable()) return false;
    const ctx = await tx.execute<{prior:string|null}>(sql`select current_setting('app.tenant_id',true) as prior`);
    const prior = ctx.rows[0]?.prior;
    if (prior && prior !== tenant) return false;
    await tx.execute(sql`select set_config('app.tenant_id',${tenant},true)`);
    const scope = await tx.execute(sql`select 1 from tenant_organization_legacy_branches l
      join organizations o on o.id=l.organization_id and o.tenant_id=l.tenant_id and o.id=${organization} and o.status='ACTIVE' and o.version=1
      join tenants t on t.id=l.tenant_id and t.status='ACTIVE' and t.policy_version=1 and t.version=1
      where l.tenant_id=${tenant} and l.legacy_branch_id=${user.branchId}
        and not exists(select 1 from principals where legacy_user_id=${user.id})
        and not exists(select 1 from role_package_versions where constraint_document->'body'->>'kind'='crm_ceiling_v1'
          and constraint_document->'body'->>'user'=${String(user.id)})
      for share of l,o,t`);
    await tx.execute(sql`select set_config('app.tenant_id',${prior || ""},true)`);
    if (scope.rows.length !== 1) return false;
  }
  return true;
}

export async function registrationAccess(tx:Tx, user:typeof usersTable.$inferSelect): Promise<LoginAccess|null> {
  const leadId = registrationLeadId(user.createdFromSource);
  if (!leadId || user.role !== "student" || user.deletedAt || !user.isActive || !user.emailVerified ||
      user.activationPending || user.managingAgentId != null || !user.branchId || !user.email) return null;
  if (!await registrationBranchAllowed(tx,user)) return null;
  const owned = await tx.execute<NonNullable<LoginAccess["registration"]>>(sql`
    select r.selected_program_id as "programId",p.name as "programName",i.name as "universityName"
    from users u join leads l on l.id=${leadId} and u.created_from_source='student_registration:'||l.id::text
      join branches b on b.id=l.branch_id and b.archived_at is null
      join student_registration_profiles r on r.user_id=u.id
      left join programs p on p.id=r.selected_program_id
      left join universities i on i.id=p.university_id
    where u.id=${user.id} and u.role='student' and u.deleted_at is null and u.email_verified and u.is_active
      and not u.activation_pending and u.managing_agent_id is null and u.email=${user.email}
      and u.branch_id=${user.branchId} and u.branch_id=l.branch_id and l.email=u.email
      and l.source='student_registration' and l.origin_type='direct' and l.agent_id is null
      and l.agency_assigned_to_id is null and l.deleted_at is null and l.converted_student_id is null
      and l.status <> 'converted' and r.declaration_status='declared'
      and not exists(select 1 from students s where s.user_id=u.id or s.origin_lead_id=l.id)
    for share of u,l,b,r`);
  if (owned.rows.length !== 1) return null;
  return { accessMode:"registration", registration:owned.rows[0], permissions:[], agentStaffPermissions:[] };
}

// A completed direct registration establishes a non-delegable relationship,
// not a staff membership. Never manufacture a signed package, or fall back
// from a missing/revoked package for a previously enrolled principal.
const portalKeys = [
  "dashboard.view", "applications.view", "documents.view", "documents.upload",
  "documents.download", "course_finder.access",
] as const;

async function registeredStudentLimit(tx:Tx,user:User) {
  if (user.role!=="student" || !user.branchId || user.managingAgentId!==null ||
      !crmRequired() || !adminMfaStagingAvailable()) return null;
  if (!await registrationBranchAllowed(tx,user)) return null;
  // The submitted chain, including the original program, is allocated in a
  // single server transaction. Email is a consistency check, never a lookup.
  const rows=await tx.execute<{student:number;lead:number;application:number;program:number}>(sql`
    select s.id student,l.id lead,a.id application,a.program_id program
    from users u
      join branches b on b.id=u.branch_id and b.archived_at is null
      join students s on s.user_id=u.id and s.branch_id=b.id and s.deleted_at is null
      join leads l on l.id=s.origin_lead_id and l.converted_student_id=s.id and l.branch_id=b.id
      join student_registration_profiles r on r.user_id=u.id and r.declaration_status='declared'
      join applications a on a.student_id=s.id and a.lead_id=l.id and a.branch_id=b.id
        and a.program_id=r.selected_program_id and a.deleted_at is null
    where u.id=${user.id} and u.role='student' and u.created_from_source='student_registration'
      and u.is_active and u.email_verified and not u.activation_pending and u.deleted_at is null
      and u.managing_agent_id is null and u.branch_id=${user.branchId} and u.password_hash is not null
      and length(trim(u.email))>0 and s.email=u.email and l.email=u.email
      and s.status in ('active','done') and s.origin_type='direct' and s.agent_id is null and s.agency_assigned_to_id is null
      and l.source='student_registration' and l.status='converted' and l.deleted_at is null
      and l.origin_type='direct' and l.agent_id is null and l.agency_assigned_to_id is null
      and a.origin_type='direct' and a.agent_id is null
      and not exists(select 1 from students other where other.user_id=u.id and other.id<>s.id)
    for share of u,b,s,l,r,a`);
  if (rows.rows.length!==1) return null;
  const row=rows.rows[0];
  const scope:CrmScope={kind:"STUDENT_SELF",subject:row.student,branches:[user.branchId],parent:null};
  const digest=createHash("sha256").update(canonicalJson({
    kind:"submitted_registration_self_v1",tenant,organization,user:user.id,scope,...row,
  })).digest("hex");
  return {digest,scope,grants:[...portalKeys] as string[],switches:[] as string[],registration:true};
}

async function requestLimit(tx:Tx,user:User,directStudent:boolean) {
  const signed=await readCrmCeiling(tx,user);
  if (signed) return {digest:packageDigest(signed),scope:signed.scope,grants:signed.grants,
    switches:signed.switches,registration:false};
  return directStudent ? registeredStudentLimit(tx,user) : null;
}

// Called with the subject row locked, before the session cap or any credential
// is changed. Session projections are display hints and never re-used as grants.
export async function crmLoginAccess(tx:Tx,user:User,delegated:boolean):Promise<LoginAccess|null> {
  const body=await requestLimit(tx,user,!delegated && user.role==="student");
  if (!body) {
    if (!delegated && user.role==="student" && await pendingStudentProfile(tx,user)) {
      return {accessMode:"self_read_only",permissions:[],agentStaffPermissions:[]};
    }
    return null;
  }
  const rows=await tx.execute<{permissions:unknown}>(sql`select permissions from roles where name=${user.role} for share`);
  if (rows.rows.length>1) return null;
  const live=crmKeys(user,rows.rows[0]?.permissions);
  const permissions=live.grants.filter(key=>body.grants.includes(key));
  const switches=live.switches.filter(key=>body.switches.includes(key));
  return {accessMode:"approved",permissions,agentStaffPermissions:[...permissions,...switches]};
}

export async function checkSessionPackage(tx:Tx,user:typeof usersTable.$inferSelect,delegated:boolean) {
  if (registrationLeadId(user.createdFromSource)) {
    const access = !delegated && await registrationAccess(tx, user);
    if (!access) throw new CrmApprovalRequired();
    return access;
  }
  if (!crmRequired()) return undefined;
  if (!adminMfaStagingAvailable() || user.deletedAt) throw new CrmApprovalRequired();
  if (!user.isActive) {
    if (!delegated && user.role==="student" && user.createdFromSource==="public_apply" &&
      user.activationPending && user.emailVerified===false && user.passwordHash) {
      return {accessMode:"verify_email",permissions:[],agentStaffPermissions:[]} satisfies LoginAccess;
    }
    throw new CrmApprovalRequired();
  }
  if (user.role==="institution_user" && !delegated) {
    return {accessMode:"institution",permissions:[],agentStaffPermissions:[]} satisfies LoginAccess;
  }
  const projection=await crmLoginAccess(tx,user,delegated);
  if (!projection) throw new CrmApprovalRequired();
  return projection;
}

type Identity = {id:number;role:string;branchId?:number|null;managingAgentId?:number|null};
type Proof = {
  digest: string;
  registration: boolean;
  self: Readonly<{id: number; branch: number}> | null;
  principal: number;
  role: string;
  branch: number | null;
  agency: number | null;
  grants: ReadonlySet<string>;
  switches: ReadonlySet<string>;
};
const proofs = new WeakMap<object,Proof>();
function currentProof(actor: Identity) {
  const proof = proofs.get(actor);
  return proof && proof.principal === actor.id && proof.role === actor.role &&
    proof.branch === (actor.branchId ?? null) && proof.agency === (actor.managingAgentId ?? null)
    ? proof : undefined;
}

// The subject comes from the live, server-bound STUDENT_SELF scope. A caller cannot
// substitute a different student ID even when both students share a branch.
export function crmStudentTarget(actor: Identity, requestedId?: unknown) {
  const proof = currentProof(actor);
  if (!proof?.self || proof.role !== "student") return null;
  if (requestedId !== undefined && requestedId !== String(proof.self.id)) return null;
  return proof.self;
}

// Only bindCrmCeiling may issue this proof, after a signed package or a
// direct submitted self relationship has been checked against the database.
export function crmActionAllowed(actor: Identity, alternatives: readonly string[]) {
  const proof = currentProof(actor);
  if (!proof) return false;
  if (alternatives.includes("student.self") && proof.role === "student") return !!proof.self;
  return permitsApprovedAction(proof, alternatives);
}

// Decision only. A value passed here cannot create a request proof.
export function permitsApprovedAction(
  proof: Pick<Proof, "role" | "grants" | "switches">,
  alternatives: readonly string[],
) {
  return alternatives.some(key => {
    if (key === "session.self") return true;
    if (key === "agency.commissions")
      return proof.role === "agent_staff" ? proof.switches.has("commissions") :
        isAgentRole(proof.role) && proof.grants.has("finance.commissions_view");
    if (key === "inbox.member")
      return proof.role === "agent_staff" ? proof.switches.has("messages") : proof.grants.has("dashboard.view");
    if (key === "optional.editorial") return proof.grants.has("catalog.edit");
    if (key === "optional.catalog")
      return proof.grants.has("course_finder.access") &&
        (proof.role !== "agent_staff" || proof.switches.has("course_finder"));
    if (!catalog.has(key) || !proof.grants.has(key)) return false;
    if (proof.role !== "agent_staff") return true;
    const area = key.split(".")[0];
    return !["leads","applications","students","documents","course_finder","academy"].includes(area) ||
      proof.switches.has(area);
  });
}
export async function bindCrmCeiling(actor:object, user:User, grants:Set<string>, switches:Set<string>,directStudent=false) {
  if (!crmRequired()) return true;
  if (!adminMfaStagingAvailable()) return false;
  if (user.role==="institution_user") {
    grants.clear(); switches.clear(); // Admissions checks its own membership and versioned authority.
    return true;
  }
  const body=await db.transaction(tx=>requestLimit(tx,user,directStudent));
  if (!body) return false;
  for (const grant of grants) if (!body.grants.includes(grant)) grants.delete(grant);
  for (const key of switches) if (!body.switches.includes(key)) switches.delete(key);
  if (proofs.has(actor)) return false;
  proofs.set(actor, {
    digest:body.digest,registration:body.registration,principal:user.id,role:user.role,branch:user.branchId,
    self:body.scope.kind === "STUDENT_SELF" && body.scope.branches.length === 1
      ? Object.freeze({ id:body.scope.subject, branch:body.scope.branches[0] }) : null,
    agency:user.managingAgentId,grants:new Set(grants),switches:new Set(switches),
  });
  return true;
}

export async function revalidateCrmCeiling(tx:Tx,actor:object,user:User) {
  if (!crmRequired()) return true;
  if (!adminMfaStagingAvailable() || user.role==="institution_user" || !proofs.has(actor)) return false;
  const proof=currentProof(actor as Identity);
  if (!proof || proof.principal!==user.id || proof.role!==user.role || proof.branch!==user.branchId ||
      proof.agency!==user.managingAgentId) return false;
  const body=await requestLimit(tx,user,proof.registration);
  return !!body && proof.digest===body.digest;
}
