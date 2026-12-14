import { after, before } from "node:test";
import { branchesTable, db, leadsTable, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import { inboxBus } from "../src/lib/inbox/eventBus";

// These suites mutate integration settings and CRM rows. Never use a shared DB.
export function installIntakeFixture(run: string) {
  const previous = process.env.PUBLIC_INTAKE_BRANCH_ID;
  let branchId: number | undefined;
  before(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (process.env.NODE_ENV !== "test" || process.env.STAGING_AUDIT_DISPOSABLE !== "1" ||
        process.env.ALLOW_LIVE_INTEGRATIONS !== "false" || process.env.EMAIL_DELIVERY_DISABLED !== "true" ||
        !["postgres:", "postgresql:"].includes(url.protocol) || url.host !== "127.0.0.1:5433" ||
        url.pathname !== "/fasos_apply_local" || url.search || url.hash) {
      throw new Error("Use the isolated staging inbox test database with delivery disabled");
    }
    const [branch] = await db.insert(branchesTable).values({ name: "Inbox test " + run }).returning();
    branchId = branch.id;
    process.env.PUBLIC_INTAKE_BRANCH_ID = String(branchId);
  });
  after(async () => {
    if (previous == null) delete process.env.PUBLIC_INTAKE_BRANCH_ID;
    else process.env.PUBLIC_INTAKE_BRANCH_ID = previous;
    try {
      if (branchId != null) {
        await db.delete(leadsTable).where(eq(leadsTable.branchId, branchId));
        await db.delete(branchesTable).where(eq(branchesTable.id, branchId));
      }
    } finally {
      await inboxBus.shutdown();
      await pool.end();
    }
  });
}
