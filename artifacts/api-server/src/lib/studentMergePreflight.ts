import { createHash } from "node:crypto";
import type { Request } from "express";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, usersTable, rolesTable, sessionsTable, studentsTable, getAllPermissions } from "@workspace/db";
import { applyPermissionOverrides } from "./permissions";
import { lockWriteActor, WriteAuthorityChanged } from "./writeAuthority";
import { SESSION_COOKIE } from "./replitAuth";
import { isAbsoluteSessionExpired } from "./sessionLifetime";

export class MergePreflightError extends Error {
  constructor(public status:number, public code:string){super(code);}
}
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const fail=(status:number,code:string):never=>{throw new MergePreflightError(status,code);};
/** Narrow read-only business corridor, not a merge grant. Actor/role/session
 * locks last through the snapshot. No bearer, impersonation or role fallback. */
export async function lockMergeReviewer(req:Request,tx:Tx,expectedActorId:number,mutation=false){
  if(!req.user || req.user.role!=="super_admin" || req.apiTokenAuth || req.headers.authorization!==undefined) return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  const sid=req.cookies?.[SESSION_COOKIE];
  if(typeof sid!=="string" || !/^[a-f0-9]{64}$/.test(sid)) return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  const [actor]=await tx.select({id:usersTable.id,role:usersTable.role,active:usersTable.isActive,deleted:usersTable.deletedAt,
    overrides:sql<unknown>`CASE WHEN ${usersTable.permissionOverrides} IS NULL THEN NULL WHEN octet_length(${usersTable.permissionOverrides}::text)<=65536 THEN ${usersTable.permissionOverrides} ELSE '{"invalid":null}'::jsonb END`})
    .from(usersTable).where(eq(usersTable.id,req.user.id)).for("share");
  if(!actor?.active||actor.deleted||actor.role!=="super_admin")return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  if(actor.id!==expectedActorId)return fail(409,"MERGE_PREVIEW_ACTOR_CHANGED");
  const [role]=await tx.select({permissions:sql<unknown>`CASE WHEN octet_length(${rolesTable.permissions}::text)<=65536 THEN ${rolesTable.permissions} ELSE NULL END`})
    .from(rolesTable).where(eq(rolesTable.name,actor.role)).for("share");
  if(!role||!Array.isArray(role.permissions)||role.permissions.length>500||role.permissions.some(p=>typeof p!=="string"||p.length>120))return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  const overrides=actor.overrides;
  if(overrides!==null && (typeof overrides!=="object"||Array.isArray(overrides)||Object.keys(overrides).length>500
    ||Object.entries(overrides).some(([key,value])=>key.length>120||typeof value!=="boolean")))return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  const permissions=applyPermissionOverrides(getAllPermissions(),overrides as Record<string,boolean>|null);
  const required=mutation?["students.view","students.edit","students.delete"]:["students.view","students.edit"];
  if(!required.every(p=>permissions.has(p)))return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  const [session]=await tx.select({owner:sessionsTable.userId,expire:sessionsTable.expire,subject:sql<unknown>`${sessionsTable.sess}->'user'->'id'`,
    role:sql<unknown>`${sessionsTable.sess}->'user'->'role'`,issued:sql<unknown>`${sessionsTable.sess}->'issued_at'`,
    impersonated:sql<boolean>`${sessionsTable.sess} ? 'originalSid' OR ${sessionsTable.sess} ? 'originalUser'`})
    .from(sessionsTable).where(eq(sessionsTable.sid,sid)).for("share");
  if(!session||session.owner!==actor.id||session.subject!==actor.id||session.role!==actor.role||session.impersonated||session.expire.getTime()<=Date.now()
    ||typeof session.issued!=="number"||!Number.isSafeInteger(session.issued)||session.issued<=0||session.issued>Date.now()||isAbsoluteSessionExpired(session.issued))return fail(403,"MERGE_PREVIEW_FORBIDDEN");
  try { await lockWriteActor(tx,req,required); }
  catch (error) {
    if (error instanceof WriteAuthorityChanged) return fail(403,"MERGE_PREVIEW_FORBIDDEN");
    throw error;
  }
  return actor;
}

const groups:Record<string,string>={applications:"applications",application_creation_requests:"history",application_eligibility_receipts:"history",
  documents:"documents",document_profile_reviews:"documents",education_records:"education",student_education_records:"education",
  commissions:"finance",staff_commissions:"finance",invoices:"finance",service_fees:"finance",external_contacts:"communication",
  message_campaign_recipients:"communication",follow_ups:"work",leads:"work",social_attributed_leads:"work",portal_submissions:"history"};
const ident=(s:string)=>'"'+s.replace(/"/g,'""')+'"';
/** Discover FK coverage, but NEVER count FORCE/RLS rows as zero without active
 * tenant authority. Non-FK/JSON identity references remain explicitly unknown.
 * Counts are NOT a survivorship/identity decision or an executable plan. */
export async function studentMergePreflight(tx:Tx,sourceId:number,targetId:number){
  const people=await tx.select({id:studentsTable.id,userId:studentsTable.userId,agentId:studentsTable.agentId,branchId:studentsTable.branchId,
    email:sql<string|null>`CASE WHEN octet_length(${studentsTable.email})<=254 THEN lower(trim(${studentsTable.email})) ELSE NULL END`,
    phone:sql<string|null>`CASE WHEN octet_length(${studentsTable.phone})<=80 THEN regexp_replace(${studentsTable.phone},'[^0-9]+','','g') ELSE NULL END`,
    passport:sql<string|null>`CASE WHEN octet_length(${studentsTable.passportNumber})<=160 THEN upper(regexp_replace(${studentsTable.passportNumber},'[^A-Za-z0-9]+','','g')) ELSE NULL END`})
    .from(studentsTable).where(and(sql`${studentsTable.id} IN (${sourceId},${targetId})`,isNull(studentsTable.deletedAt))).orderBy(studentsTable.id).for("share");
  if(people.length!==2)return fail(404,"MERGE_PREVIEW_NOT_AVAILABLE");
  const source=people.find(p=>p.id===sourceId)!,target=people.find(p=>p.id===targetId)!;
  const metadata=await tx.execute<{schema:string;table:string;column:string;rls:boolean;single:boolean}>(sql`
    SELECT n.nspname AS "schema",t.relname AS "table",a.attname AS "column",t.relrowsecurity OR t.relforcerowsecurity AS rls,
      cardinality(c.conkey)=1 AND cardinality(c.confkey)=1 AS single
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      JOIN pg_class r ON r.oid=c.confrelid JOIN pg_namespace rn ON rn.oid=r.relnamespace
      JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND rn.nspname='public' AND r.relname='students'
    ORDER BY n.nspname,t.relname,c.conname LIMIT 101`);
  if(metadata.rows.length>100)return fail(409,"MERGE_PREVIEW_SCOPE_LIMIT");
  const allowed=metadata.rows.filter(r=>r.schema==="public"&&!r.rls&&r.single&&groups[r.table]&&r.column===(["leads","social_attributed_leads"].includes(r.table)?"converted_student_id":"student_id"));
  if(new Set(allowed.map(r=>r.table+":"+r.column)).size!==allowed.length)return fail(409,"MERGE_PREVIEW_SCOPE_LIMIT");
  const unknown=metadata.rows.length-allowed.length;
  // Identifiers come only from PostgreSQL metadata AND an explicit category
  // allowlist, never from HTTP. IDs remain bound SQL parameters.
  const parts=allowed.map(r=>sql`SELECT ${r.table}::text AS name,
    count(*) FILTER(WHERE ${sql.raw(ident(r.column))}=${sourceId})::integer AS source,
    count(*) FILTER(WHERE ${sql.raw(ident(r.column))}=${targetId})::integer AS target
    FROM ${sql.raw(ident(r.schema)+'.'+ident(r.table))} WHERE ${sql.raw(ident(r.column))} IN (${sourceId},${targetId})`);
  const counts=parts.length?(await tx.execute<{name:string;source:number;target:number}>(sql.join(parts,sql` UNION ALL `))).rows:[];
  const aggregate:Record<string,{source:number;target:number}>={};
  for(const row of counts){if(!Number.isSafeInteger(row.source)||!Number.isSafeInteger(row.target)||row.source<0||row.target<0)return fail(409,"MERGE_PREVIEW_SCOPE_LIMIT");
    const value=aggregate[groups[row.name]]??={source:0,target:0};value.source+=row.source;value.target+=row.target;}
  const same=(key:"email"|"phone"|"passport")=>Boolean(source[key]&&target[key]&&source[key]===target[key]);
  const blockers=["MERGE_RUNTIME_NOT_ADOPTED","NON_FK_RELATIONSHIPS_REQUIRE_REVIEW"];
  if(unknown)blockers.push("SCOPED_RELATIONSHIPS_UNKNOWN");
  if(source.userId!==null&&target.userId!==null&&source.userId!==target.userId)blockers.push("SEPARATE_LOGIN_ACCOUNTS");
  if(source.agentId!==target.agentId)blockers.push("AGENCY_CONFLICT");
  if(source.branchId!==target.branchId)blockers.push("BRANCH_CONFLICT");
  if((aggregate.history?.source??0)+(aggregate.history?.target??0)>0)blockers.push("IMMUTABLE_HISTORY_REQUIRES_MAPPING");
  const snapshot={schemaVersion:1,sourceId,targetId,matches:{email:same("email"),phone:same("phone"),passport:same("passport")},
    relationships:Object.entries(aggregate).sort(([a],[b])=>a.localeCompare(b)).map(([group,value])=>({group,...value})),
    coverage:{directForeignKeys:metadata.rows.length,inspectedForeignKeys:allowed.length,scopedOrUnclassifiedForeignKeys:unknown,nonForeignKeyReferences:"not_yet_adopted"},
    blockers,canExecute:false,proposedStrategy:"reversible_identity_mapping",authorizationEffect:"NONE",recordsChanged:0};
  return {...snapshot,contentHash:createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")};
}
