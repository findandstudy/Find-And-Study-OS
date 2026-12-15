import { createHash } from "node:crypto";
import type { Request } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { db, portalUniversitiesTable } from "@workspace/db";
import { enqueuePortalWorkerJob, portalCommandBinding } from "@workspace/portal-runner";
import { SESSION_COOKIE } from "./replitAuth";
import { WriteAuthorityChanged, lockWriteActor } from "./writeAuthority";
import { writeAuditInTransaction, type AuditTransaction } from "./transactionAudit";

type Partner = Pick<typeof portalUniversitiesTable.$inferSelect,
  "id" | "universityKey" | "adapterKey" | "verificationGeneration">;
type Command = { requestKey: string } & (
  { kind: "test_login"; partner: Partner } |
  { kind: "program_catalog_sync"; partner: Partner; level: string } |
  { kind: "status_sweep" }
);
const settings = ["settings.view", "settings.edit"];
const actions = {
  test_login: "queue_portal_test_login",
  status_sweep: "queue_portal_status_sync",
  program_catalog_sync: "queue_portal_program_sync",
};

export async function portalSettingsTransaction<T>(req: Request, work: (tx: AuditTransaction) => Promise<T>) {
  return db.transaction(async tx => {
    if (!req.user || !["admin","super_admin"].includes(req.user.role)) throw new WriteAuthorityChanged();
    await lockWriteActor(tx, req, settings);
    const result = await work(tx);
    await lockWriteActor(tx, req, settings);
    return result;
  });
}

export function queuePortalCommand(req: Request, input: Command) {
  return portalSettingsTransaction(req, async tx => {
    const actor = req.user!;
    const sid = req.cookies?.[SESSION_COOKIE];
    if (typeof sid !== "string" || !sid) throw new WriteAuthorityChanged();
    if (input.kind === "status_sweep") {
      if (actor.role !== "super_admin") throw new WriteAuthorityChanged();
      await lockWriteActor(tx, req, ["applications.view","applications.edit","records.view_others","records.view_unassigned"]);
    } else {
      const target = input.partner;
      const [live] = await tx.select({ active: portalUniversitiesTable.isActive }).from(portalUniversitiesTable)
        .where(and(eq(portalUniversitiesTable.id, target.id), isNull(portalUniversitiesTable.deletedAt),
          eq(portalUniversitiesTable.universityKey, target.universityKey),
          eq(portalUniversitiesTable.adapterKey, target.adapterKey),
          eq(portalUniversitiesTable.verificationGeneration, target.verificationGeneration))).for("share");
      if (!live || (input.kind === "program_catalog_sync" && !live.active)) throw new WriteAuthorityChanged();
    }
    const sessionDigest = createHash("sha256").update(sid).digest("hex");
    const actorBinding = await portalCommandBinding(tx, actor.id, sessionDigest, input.kind);
    if (!actorBinding) throw new WriteAuthorityChanged();
    const portalUniversityId = input.kind === "status_sweep" ? null : input.partner.id;
    const job = await enqueuePortalWorkerJob({
      kind: input.kind, requestKey: input.requestKey, portalUniversityId, requestedBy: actor.id,
      payload: { sessionDigest, actorBinding,
        ...(input.kind === "status_sweep" ? {} : {generation:input.partner.verificationGeneration}),
        ...(input.kind === "program_catalog_sync" ? {level:input.level} : {}) },
    }, tx);
    await writeAuditInTransaction(tx, actor.id, actions[input.kind],
      portalUniversityId === null ? "portal_submission" : "portal_university", portalUniversityId ?? undefined,
      { workerJobId: job.id, replay: job.replay }, req.ip);
    return job;
  });
}
