import {
  db,
  notificationRulesTable,
  DEFAULT_NOTIFICATION_RULES,
} from "@workspace/db";
import { sql } from "drizzle-orm";
/**
 * Idempotently materialise the built-in notification rules.
 *
 * This is intentionally invoked by the explicit worker-zero bootstrap. Keeping
 * it out of the notifications route prevents a database write merely because a
 * route module was imported by a test, migration tool, or secondary process.
 */
export async function seedNotificationRules(): Promise<void> {
  if (process.env.NODE_ENV !== "test") throw new Error("Notification seed is limited to test fixtures");
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('seed_notification_rules'))`);
    const existing = await tx.select().from(notificationRulesTable);
    const existingEvents = new Set(existing.map((rule) => rule.event));

    let added = 0;
    for (const rule of DEFAULT_NOTIFICATION_RULES) {
      if (existingEvents.has(rule.event)) continue;
      await tx.insert(notificationRulesTable).values({
        event: rule.event,
        name: rule.name,
        category: rule.category,
        channels: rule.channels,
        recipientType: rule.recipientType,
        recipientRoles: rule.recipientRoles,
        isActive: true,
      });
      added += 1;
    }

    if (added > 0) {
      console.log(`[notifications] Seeded ${added} new notification rules`);
    }
  });
}
