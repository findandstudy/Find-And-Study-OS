import { db, auditLogsTable } from "@workspace/db";

export type AuditTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A result receipt is part of the business transaction, never diagnostic-only. */
export async function writeAuditInTransaction(
  tx: AuditTransaction, userId: number | null, action: string, resource: string,
  resourceId?: number, changes?: object, ipAddress?: string,
): Promise<void> {
  await tx.insert(auditLogsTable).values({ userId, action, resource, resourceId,
    changes: changes ? JSON.stringify(changes) : null, ipAddress: ipAddress || null });
}

export async function writeAuditObjectInTransaction(tx: AuditTransaction, options: {
  userId?: number | null; action: string; resource: string; resourceId?: number | null;
  changes?: Record<string,unknown> | null; ipAddress?: string | null;
}): Promise<void> {
  await writeAuditInTransaction(tx,options.userId??null,options.action,options.resource,options.resourceId??undefined,options.changes??undefined,options.ipAddress??undefined);
}
