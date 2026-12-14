import { diagnosticAuditFields } from "./diagnosticAudit";
import { logOperationalError } from "./operationalLog";
import { db, auditLogsTable } from "@workspace/db";

export async function writeAudit(opts: {
  userId?: number | null;
  action: string;
  resource: string;
  resourceId?: number | null;
  changes?: Record<string, any> | null;
  ipAddress?: string | null;
}): Promise<void> {
  try {
    await db.insert(auditLogsTable).values({
      userId: opts.userId ?? null,
      resourceId: opts.resourceId ?? null,
      ...diagnosticAuditFields(opts.action, opts.resource, opts.changes, opts.ipAddress),
    });
  } catch (err) {
    logOperationalError("audit.write_failed", err);
  }
}
