import type { Request } from "express";
import { and, eq, isNull } from "drizzle-orm";
import {
  applicationsTable as apps, programsTable as programs, portalUniversitiesTable as portals,
  universitiesTable as schools, portalAccountUniversitiesTable as members, portalAutomationSettingsTable as settings,
} from "@workspace/db";
import { lockAssignmentTarget, lockStaffCommands } from "./applicationWriteScope";
import { lockQueueTarget, portalQueueTarget } from "./portalQueueScope";
import { WriteAuthorityChanged } from "./writeAuthority";
import type { EvidenceTx } from "./portalEvidenceScope";

type Portal = { id: number; universityKey: string; adapterKey: string; verificationGeneration: number };
type Source = typeof apps.$inferSelect;
type Initiator = { request: Request; bulk?: boolean } | { request: "automatic"; sourcePortal: Portal };

export async function portalFanoutAuthority(src: Source, initiator: Initiator, userId: number) {
  if (initiator.request !== "automatic" && initiator.request.user?.id !== userId) throw new WriteAuthorityChanged();
  const target = await portalQueueTarget(src.id, initiator.request);
  if (!target || target.studentId !== src.studentId || target.branchId !== src.branchId ||
      target.agentId !== src.agentId || target.assignedToId !== src.assignedToId || target.stage !== src.stage ||
      target.universityId !== src.universityId || target.programId !== src.programId) throw new WriteAuthorityChanged();
  return { ...initiator, target };
}

async function lockPortal(tx: EvidenceTx, portal: Portal) {
  const [current] = await tx.select().from(portals).where(and(
    eq(portals.id, portal.id), eq(portals.universityKey, portal.universityKey),
    eq(portals.adapterKey, portal.adapterKey), eq(portals.verificationGeneration, portal.verificationGeneration),
    eq(portals.isActive, true), isNull(portals.deletedAt),
  )).for("share");
  if (!current) throw new WriteAuthorityChanged();
  return current;
}

// A fan-out may outlive the session that started it. Recheck every destination
// under its own transaction, including reused applications and aggregator members.
export async function lockFanoutDestination(tx: EvidenceTx, input: {
  authority: Awaited<ReturnType<typeof portalFanoutAuthority>>;
  source: Source; destination: Portal; viaAggregator: boolean; universityId: number;
  program: { id: number; updatedAt: Date }; existingId?: number; mode: "real" | "dry";
}) {
  const {authority, source, universityId, destination, program, existingId} = input;
  await lockQueueTarget(tx, authority.target, authority.request);
  const [current] = await tx.select({updatedAt: apps.updatedAt}).from(apps).where(eq(apps.id, source.id));
  if (!current || current.updatedAt.getTime() !== source.updatedAt.getTime()) throw new WriteAuthorityChanged();
  if (authority.request === "automatic") {
    const [config] = await tx.select().from(settings).limit(1).for("share");
    const route = await lockPortal(tx, authority.sourcePortal);
    if (!config?.isEnabled || config.mode !== input.mode || (route.fanOutMode ?? config.fanOutMode) !== "auto" ||
        !Array.isArray(config.triggerStages) || !config.triggerStages.includes(source.stage)) throw new WriteAuthorityChanged();
  } else {
    const required = ["applications.view","applications.edit","applications.create"];
    if (authority.bulk) required.push("settings.view","settings.edit","records.view_others","records.view_unassigned");
    const ids = [...new Set([source.id, ...(existingId == null ? [] : [existingId])])];
    const {rows} = await lockStaffCommands(tx, authority.request, ids, required);
    if (rows.length !== ids.length) throw new WriteAuthorityChanged();
  }
  if (existingId == null) await lockAssignmentTarget(tx, source.assignedToId, [source]);
  else {
    const [reuse] = await tx.select().from(apps).where(and(eq(apps.id, existingId), isNull(apps.deletedAt))).for("update");
    if (!reuse || reuse.studentId !== source.studentId || reuse.branchId !== source.branchId ||
        reuse.agentId !== source.agentId || reuse.universityId !== universityId || reuse.programId !== program.id ||
        reuse.season !== source.season) throw new WriteAuthorityChanged();
  }
  const portal = await lockPortal(tx, destination);
  if (input.viaAggregator) {
    const [link] = await tx.select({school: members.catalogUniversityId}).from(members).where(and(
      eq(members.portalKey, portal.universityKey), eq(members.catalogUniversityId, universityId),
      eq(members.enabled, true),
    )).for("share");
    if (!portal.isMultiPortal || !link) throw new WriteAuthorityChanged();
  } else if (portal.crmUniversityId !== universityId) throw new WriteAuthorityChanged();
  const [catalog] = await tx.select({updatedAt: programs.updatedAt}).from(programs)
    .innerJoin(schools, eq(schools.id, programs.universityId)).where(and(
      eq(schools.id, universityId), eq(schools.isActive, true), eq(programs.id, program.id), eq(programs.isActive, true),
    )).for("share");
  if (!catalog || catalog.updatedAt.getTime() !== program.updatedAt.getTime()) throw new WriteAuthorityChanged();
}
