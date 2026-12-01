import { db, auditLogsTable } from "@workspace/db";
import { randomUUID } from "node:crypto";
import type { NotificationResource } from "@workspace/api-zod";
export const newNotificationDeliveryId = () => randomUUID();
export type DeliveryStatus =
  | "recorded"
  | "attempting"
  | "sent"
  | "queued"
  | "blocked"
  | "failed"
  | "unknown"
  | "simulated";
/** Existing append-only audit storage is indexed by resource+recipient. Never
 * write addresses, message contents, credentials or provider errors here. */
export async function notificationDeliveryReceipt(input: {
  operationId: string;
  userId: number;
  event: string;
  channel: "in_app" | "email" | "whatsapp";
  status: DeliveryStatus;
  notificationId?: number;
  actorId?: number;
  code?: string;
  binding?: NotificationResource | null;
}) {
  await db.insert(auditLogsTable).values({
    userId: input.actorId ?? null,
    action: "notification_delivery",
    resource: "notification_delivery",
    resourceId: input.userId,
    changes: JSON.stringify({
      version: 1,
      operationId: input.operationId,
      event: input.event,
      channel: input.channel,
      status: input.status,
      ...(input.notificationId ? { notificationId: input.notificationId } : {}),
      ...(input.code ? { code: input.code } : {}),
      ...(input.binding ? { binding: input.binding } : {}),
    }),
  });
}
