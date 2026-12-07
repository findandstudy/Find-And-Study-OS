import { writeAuditInTransaction } from "../lib/transactionAudit";
import { requireEmailAutomationHuman } from "../lib/notifications/emailAutomationPolicy";
import { getVisibleBranchIds } from "../lib/branchScope";
import { CRM_UAT_EMAIL_TEMPLATE, CRM_UAT_WHATSAPP_TEMPLATE, crmCampaignUatEnabled } from "../lib/inbox/crmCampaignUat";
import { Router, type IRouter } from "express";
import {
  db,
  conversationsTable,
  conversationParticipantsTable,
  messagesTable,
  broadcastsTable,
  usersTable,
  notificationsTable,
  messageTemplatesTable,
  emailTemplateVersionsTable,
  studentsTable,
  leadsTable,
  agentsTable,
  documentsTable,
  applicationsTable,
  channelAccountsTable,
  externalContactsTable,
  agentIntegrationsTable,
} from "@workspace/db";
import { eq, and, desc, asc, sql, inArray, ilike, or, isNull, ne } from "drizzle-orm";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit } from "../lib/auth";
import { STAFF_ROLES, ADMIN_ROLES, AGENT_ROLES, isAgentRole } from "../lib/roles";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { sendZernioConversationMessage } from "../lib/inbox/outboundMessage";
import { sendZernioTemplate } from "../lib/inbox/zernioSend";
import { resolveZernioWhatsAppAccount } from "../lib/inbox/zernioTemplates";
import { isWithin24hWindow, sendWhatsAppText } from "../lib/inbox/channels/whatsapp";
import { toE164 } from "../lib/inbox/phone";
import { isAgentSourcedAndBlockedForStaff } from "../lib/rbac/agentSourceScope";
import { maybeAutoReply } from "../lib/inbox/botAutoReply";
import { invalidateNotificationCounts } from "../lib/notificationCountCache";
import { getAgencyStaffWithLegacy } from "../lib/agencyStaff";
import { getAgentRecord, getAgentVisibleIds } from "../lib/agentVisibility";
import { resolveAgentFeatures } from "../lib/agentFeatures";
import { decryptConfig } from "../lib/encryption";
import { sendTenantEmail } from "../lib/email";
import { emailAutomationHumanAllowed } from "../lib/notifications/emailAutomationPolicy";
import { ObjectNotFoundError, ObjectStorageService } from "../lib/objectStorage";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";

const router: IRouter = Router();
const messageObjectStorage = new ObjectStorageService();

type MessageAttachmentInput = {
  fileName: string;
  fileUrl: string;
  fileType?: string;
  fileSize: number;
};

function attachmentObjectPath(attachment: MessageAttachmentInput): string | null {
  const prefix = "/api/storage/objects/";
  if (!attachment.fileUrl.startsWith(prefix)) return null;
  const objectPath = attachment.fileUrl.slice("/api/storage".length);
  return objectPath.startsWith("/objects/") ? objectPath : null;
}

async function verifyMessageAttachment(attachment: MessageAttachmentInput): Promise<{
  objectPath: string;
  bytes: Buffer;
  contentType: string;
}> {
  const objectPath = attachmentObjectPath(attachment);
  if (!objectPath) throw new Error("MESSAGE_ATTACHMENT_INVALID");
  try {
    const file = await messageObjectStorage.getObjectEntityFile(objectPath);
    const [storedMetadata] = await file.getMetadata();
    const size = Number(storedMetadata.size);
    const contentType = String(storedMetadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
    if (!Number.isSafeInteger(size) || size <= 0 || size > 25 * 1024 * 1024 || !contentType) {
      throw new Error("MESSAGE_ATTACHMENT_INVALID");
    }
    const [bytes] = await file.download();
    const declaredType = String(attachment.fileType ?? "").split(";", 1)[0].trim().toLowerCase();
    if (bytes.length !== size || attachment.fileSize !== size || (declaredType && declaredType !== contentType)) {
      throw new Error("MESSAGE_ATTACHMENT_CHANGED");
    }
    return { objectPath, bytes, contentType };
  } catch (error) {
    if (error instanceof ObjectNotFoundError) throw new Error("MESSAGE_ATTACHMENT_NOT_FOUND");
    throw error;
  }
}

async function persistInternalMessage(input: {
  conversationId: number;
  senderId: number;
  content: string;
  channel: string;
  metadata: Record<string, unknown>;
  replyToId?: number | null;
  attachment?: MessageAttachmentInput | null;
  markSenderRead?: boolean;
}) {
  const verified = input.attachment ? await verifyMessageAttachment(input.attachment) : null;
  return db.transaction(async (tx) => {
    if (verified && !await consumeFinalizedUploadGrantInDrizzle(tx, {
      objectPath: verified.objectPath,
      uploadedBy: input.senderId,
      bytes: verified.bytes,
      contentType: verified.contentType,
    })) throw new Error("MESSAGE_UPLOAD_GRANT_NOT_FINALIZED");
    const [message] = await tx.insert(messagesTable).values({
      conversationId: input.conversationId,
      senderId: input.senderId,
      content: input.content,
      channel: input.channel,
      status: "sent",
      replyToId: input.replyToId || null,
      metadata: input.metadata,
    }).returning();
    const preview = input.attachment ? `📎 ${input.attachment.fileName}` : input.content.substring(0, 100);
    await tx.update(conversationsTable).set({ lastMessageAt: new Date(), lastMessagePreview: preview })
      .where(eq(conversationsTable.id, input.conversationId));
    if (input.markSenderRead) {
      await tx.update(conversationParticipantsTable).set({ lastReadAt: new Date() }).where(and(
        eq(conversationParticipantsTable.conversationId, input.conversationId),
        eq(conversationParticipantsTable.userId, input.senderId),
      ));
    }
    return message;
  });
}

const STAFF_ROLE_LIST = ["super_admin", "admin", "manager", "staff", "consultant", "accountant", "editor"];

async function getVisibleUserIdsForStaff(staffUserId: number): Promise<number[]> {
  const visibleStudents = await db
    .select({ userId: studentsTable.userId, agentId: studentsTable.agentId })
    .from(studentsTable)
    .where(and(
      or(eq(studentsTable.assignedToId, staffUserId), isNull(studentsTable.assignedToId)),
      isNull(studentsTable.deletedAt)
    ));

  const visibleLeads = await db
    .select({ agentId: leadsTable.agentId })
    .from(leadsTable)
    .where(or(eq(leadsTable.assignedToId, staffUserId), isNull(leadsTable.assignedToId)));

  const studentUserIds = visibleStudents.map(s => s.userId).filter(Boolean) as number[];
  const agentIds = new Set<number>();
  for (const s of visibleStudents) { if (s.agentId) agentIds.add(s.agentId); }
  for (const l of visibleLeads) { if (l.agentId) agentIds.add(l.agentId); }

  const assignedAgents = await db
    .select({ id: agentsTable.id, userId: agentsTable.userId })
    .from(agentsTable)
    .where(eq(agentsTable.assignedStaffId, staffUserId));
  for (const a of assignedAgents) { agentIds.add(a.id); }

  let agentUserIds: number[] = [];
  if (agentIds.size > 0) {
    const agents = await db
      .select({ userId: agentsTable.userId })
      .from(agentsTable)
      .where(inArray(agentsTable.id, Array.from(agentIds)));
    agentUserIds = agents.map(a => a.userId).filter(Boolean) as number[];
  }

  const staffUsers = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.isActive, true), inArray(usersTable.role, STAFF_ROLE_LIST)));
  const staffUserIds = staffUsers.map(u => u.id);

  return [...new Set([...staffUserIds, ...studentUserIds, ...agentUserIds, staffUserId])];
}

router.get("/conversations", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const { search } = req.query as Record<string, string>;
  const order = String(req.query.order || "desc") === "asc" ? "asc" : "desc";
  const showTests = String(req.query.showTests || "") === "true";
  const archived = String(req.query.archived || "") === "true";
  const audience = ["agent", "student"].includes(String(req.query.audience)) ? String(req.query.audience) : "all";
  const readState = ["read", "unread"].includes(String(req.query.readState)) ? String(req.query.readState) : "all";

  const myConvIds = db
    .select({ conversationId: conversationParticipantsTable.conversationId })
    .from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.userId, userId));

  const audienceRoles = audience === "student"
    ? ["student"]
    : audience === "agent"
      ? ["agent", "sub_agent", "agent_staff"]
      : [];
  const audienceConvIds = audienceRoles.length > 0
    ? db.select({ conversationId: conversationParticipantsTable.conversationId })
      .from(conversationParticipantsTable)
      .innerJoin(usersTable, eq(conversationParticipantsTable.userId, usersTable.id))
      .where(inArray(usersTable.role, audienceRoles))
    : null;

  const unreadExists = sql`EXISTS (
    SELECT 1
      FROM conversation_participants current_participant
      JOIN messages unread_message ON unread_message.conversation_id = current_participant.conversation_id
     WHERE current_participant.conversation_id = ${conversationsTable.id}
       AND current_participant.user_id = ${userId}
       AND unread_message.sender_id IS DISTINCT FROM ${userId}
       AND (current_participant.last_read_at IS NULL OR unread_message.created_at > current_participant.last_read_at)
  )`;

  let query = db
    .select({
      id: conversationsTable.id,
      type: conversationsTable.type,
      title: conversationsTable.title,
      createdById: conversationsTable.createdById,
      assignedToId: conversationsTable.assignedToId,
      isArchived: conversationsTable.isArchived,
      lastMessageAt: conversationsTable.lastMessageAt,
      lastMessagePreview: conversationsTable.lastMessagePreview,
      createdAt: conversationsTable.createdAt,
      botEnabled: conversationsTable.botEnabled,
      needsHuman: conversationsTable.needsHuman,
    })
    .from(conversationsTable)
    .where(
      and(
        inArray(conversationsTable.id, myConvIds),
        // Internal messaging list must never surface external-channel
        // conversations (WhatsApp/Messenger/Instagram/web_form). Staff become
        // "participants" of external conversations via star/subscribe, which
        // would otherwise leak them into this list.
        eq(conversationsTable.channel, "internal"),
        eq(conversationsTable.isArchived, archived),
        audienceConvIds ? inArray(conversationsTable.id, audienceConvIds) : undefined,
        readState === "unread" ? unreadExists : readState === "read" ? sql`NOT (${unreadExists})` : undefined,
        search ? ilike(conversationsTable.title, `%${search}%`) : undefined,
        // Hide test/junk conversations by default (quick-contact WhatsApp
        // stubs stuck in 'queued' and e2e-suite artifacts).
        showTests
          ? undefined
          : sql`NOT (
              COALESCE(${conversationsTable.title}, '') ILIKE 'Playwright Inbox%'
              OR COALESCE(${conversationsTable.title}, '') ILIKE 'automated e2e webhook%'
              OR (COALESCE(${conversationsTable.title}, '') ILIKE 'WhatsApp to %' AND ${conversationsTable.status} = 'queued')
            )`
      )
    )
    .orderBy(
      order === "asc"
        ? asc(conversationsTable.lastMessageAt)
        : desc(conversationsTable.lastMessageAt)
    )
    .limit(50)
    .$dynamic();

  const conversations = await query;

  const convIds = conversations.map((c) => c.id);
  let participantsMap: Record<number, any[]> = {};
  if (convIds.length > 0) {
    const participants = await db
      .select({
        conversationId: conversationParticipantsTable.conversationId,
        userId: conversationParticipantsTable.userId,
        lastReadAt: conversationParticipantsTable.lastReadAt,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
        avatarUrl: usersTable.avatarUrl,
        role: usersTable.role,
      })
      .from(conversationParticipantsTable)
      .innerJoin(usersTable, eq(conversationParticipantsTable.userId, usersTable.id))
      .where(inArray(conversationParticipantsTable.conversationId, convIds));

    const studentUserIds = participants.filter(p => p.role === "student" && !p.avatarUrl).map(p => p.userId);
    let photoMap: Record<number, string> = {};
    if (studentUserIds.length > 0) {
      const studentRows = await db
        .select({ id: studentsTable.id, userId: studentsTable.userId, studentId: studentsTable.id })
        .from(studentsTable)
        .where(and(inArray(studentsTable.userId, studentUserIds), isNull(studentsTable.deletedAt)));
      const studentIdMap: Record<number, number> = {};
      for (const s of studentRows) if (s.userId) studentIdMap[s.userId] = s.id;
      const sIds = studentRows.map(s => s.id);
      if (sIds.length > 0) {
        // Use the /students/:id/photo endpoint as a stable URL — it streams
        // from object storage (or legacy fileData) without bloating the JSON
        // payload with megabytes of base64 content per conversation list.
        const photoDocs = await db
          .select({ studentId: documentsTable.studentId, fileKey: documentsTable.fileKey, fileData: documentsTable.fileData, fileUrl: documentsTable.fileUrl })
          .from(documentsTable)
          .where(and(
            inArray(documentsTable.studentId, sIds),
            or(eq(documentsTable.type, "photo"), eq(documentsTable.type, "photograph")),
            isNull(documentsTable.deletedAt)
          ))
          .orderBy(desc(documentsTable.createdAt));
        const seen = new Set<number>();
        for (const pd of photoDocs) {
          // photoDocs is ordered newest-first; the endpoint serves ONLY the
          // latest doc, so claim the student on the first row regardless of
          // servability and map an avatar URL only if that latest doc is
          // servable (fileKey/fileData, or an http(s) fileUrl — a data:/file:
          // url is rejected 422). Falling back to an older servable doc would
          // diverge from the endpoint and yield a broken avatar.
          if (!pd.studentId || seen.has(pd.studentId)) continue;
          seen.add(pd.studentId);
          if (pd.fileKey || pd.fileData || (pd.fileUrl && /^https?:\/\//i.test(pd.fileUrl))) {
            photoMap[pd.studentId] = `/api/students/${pd.studentId}/photo`;
          }
        }
      }
      for (const p of participants) {
        if (p.role === "student" && !p.avatarUrl && studentIdMap[p.userId]) {
          const url = photoMap[studentIdMap[p.userId]];
          if (url) (p as any).avatarUrl = url;
        }
      }
    }

    for (const p of participants) {
      if (!participantsMap[p.conversationId]) participantsMap[p.conversationId] = [];
      participantsMap[p.conversationId].push(p);
    }
  }

  const unreadCounts = await db
    .select({
      conversationId: conversationParticipantsTable.conversationId,
      lastReadAt: conversationParticipantsTable.lastReadAt,
    })
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.userId, userId),
        inArray(conversationParticipantsTable.conversationId, convIds)
      )
    );

  const lastReadMap: Record<number, Date | null> = {};
  for (const u of unreadCounts) {
    lastReadMap[u.conversationId] = u.lastReadAt;
  }

  let unreadMap: Record<number, number> = {};
  if (convIds.length > 0) {
    for (const cid of convIds) {
      const lr = lastReadMap[cid];
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)` })
        .from(messagesTable)
        .where(
          and(
            eq(messagesTable.conversationId, cid),
            sql`${messagesTable.senderId} != ${userId}`,
            lr ? sql`${messagesTable.createdAt} > ${lr}` : sql`1=1`
          )
        );
      unreadMap[cid] = Number(count);
    }
  }

  res.json({
    data: conversations.map((c) => ({
      ...c,
      participants: participantsMap[c.id] || [],
      unreadCount: unreadMap[c.id] || 0,
    })),
  });
});

router.post("/conversations", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const { type = "direct", title, participantIds } = req.body;
  const userId = req.user!.id;

  if (!participantIds || !Array.isArray(participantIds) || participantIds.length === 0) {
    res.status(400).json({ error: "At least one participant is required" });
    return;
  }

  const isAdminUser = (ADMIN_ROLES as readonly string[]).includes(req.user!.role);
  if (!isAdminUser) {
    const visibleIds = await getVisibleUserIdsForStaff(userId);
    const unauthorized = participantIds.filter((pid: number) => !visibleIds.includes(pid));
    if (unauthorized.length > 0) {
      res.status(403).json({ error: "You cannot start a conversation with one or more of these users" });
      return;
    }
  }

  if (type === "direct" && participantIds.length === 1) {
    const otherId = participantIds[0];
    const existing = await db
      .select({ conversationId: conversationParticipantsTable.conversationId })
      .from(conversationParticipantsTable)
      .where(eq(conversationParticipantsTable.userId, userId));

    for (const e of existing) {
      const conv = await db.select().from(conversationsTable).where(
        and(eq(conversationsTable.id, e.conversationId), eq(conversationsTable.type, "direct"))
      );
      if (conv.length > 0) {
        const otherP = await db.select().from(conversationParticipantsTable).where(
          and(
            eq(conversationParticipantsTable.conversationId, e.conversationId),
            eq(conversationParticipantsTable.userId, otherId)
          )
        );
        if (otherP.length > 0) {
          res.json(conv[0]);
          return;
        }
      }
    }
  }

  const [conv] = await db
    .insert(conversationsTable)
    .values({ type, title: title || null, createdById: userId })
    .returning();

  const allParticipants = [...new Set([userId, ...participantIds])];
  for (const pid of allParticipants) {
    await db.insert(conversationParticipantsTable).values({
      conversationId: conv.id,
      userId: pid,
    });
  }

  res.status(201).json(conv);
});

router.get("/conversations/:id/messages", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const conversationId = parseInt(String(req.params.id), 10);
  const userId = req.user!.id;
  const { limit = "50", before } = req.query as Record<string, string>;

  const participant = await db
    .select()
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, conversationId),
        eq(conversationParticipantsTable.userId, userId)
      )
    );

  if (participant.length === 0) {
    res.status(403).json({ error: "Not a participant" });
    return;
  }

  const conditions = [eq(messagesTable.conversationId, conversationId)];
  if (before) {
    conditions.push(sql`${messagesTable.id} < ${parseInt(before, 10)}`);
  }

  const messages = await db
    .select({
      id: messagesTable.id,
      conversationId: messagesTable.conversationId,
      senderId: messagesTable.senderId,
      content: messagesTable.content,
      channel: messagesTable.channel,
      status: messagesTable.status,
      replyToId: messagesTable.replyToId,
      metadata: messagesTable.metadata,
      createdAt: messagesTable.createdAt,
      senderFirstName: usersTable.firstName,
      senderLastName: usersTable.lastName,
      senderAvatarUrl: usersTable.avatarUrl,
      senderRole: usersTable.role,
    })
    .from(messagesTable)
    .leftJoin(usersTable, eq(messagesTable.senderId, usersTable.id))
    .where(and(...conditions))
    .orderBy(desc(messagesTable.createdAt))
    .limit(parseInt(limit, 10));

  await db
    .update(conversationParticipantsTable)
    .set({ lastReadAt: new Date() })
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, conversationId),
        eq(conversationParticipantsTable.userId, userId)
      )
    );

  // Keep the bell/dashboard notification state aligned with the thread read
  // state.  Only message notifications for this exact recipient and
  // conversation are acknowledged; unrelated notifications are untouched.
  await db.update(notificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.type, "message.new"),
      eq(notificationsTable.isRead, false),
      sql`(${notificationsTable.data} ->> 'conversationId') = ${String(conversationId)}`,
    ));
  invalidateNotificationCounts(userId);

  const reversed = messages.reverse();
  const studentSenders = reversed.filter(m => m.senderRole === "student" && !m.senderAvatarUrl && m.senderId);
  if (studentSenders.length > 0) {
    const senderIds = [...new Set(studentSenders.map(m => m.senderId!))];
    const studentRows = await db
      .select({ id: studentsTable.id, userId: studentsTable.userId, studentId: studentsTable.id })
      .from(studentsTable)
      .where(and(inArray(studentsTable.userId, senderIds), isNull(studentsTable.deletedAt)));
    const sidMap: Record<number, number> = {};
    for (const s of studentRows) if (s.userId) sidMap[s.userId] = s.id;
    const sIds = Object.values(sidMap);
    if (sIds.length > 0) {
      const photoDocs = await db
        .select({ studentId: documentsTable.studentId, fileKey: documentsTable.fileKey, fileData: documentsTable.fileData, fileUrl: documentsTable.fileUrl })
        .from(documentsTable)
        .where(and(
          inArray(documentsTable.studentId, sIds),
          or(eq(documentsTable.type, "photo"), eq(documentsTable.type, "photograph")),
          isNull(documentsTable.deletedAt)
        ))
        .orderBy(desc(documentsTable.createdAt));
      const pMap: Record<number, string> = {};
      const seen = new Set<number>();
      for (const pd of photoDocs) {
        // photoDocs is ordered newest-first; the endpoint serves ONLY the latest
        // doc, so claim the student on the first row regardless of servability
        // and map an avatar URL only if that latest doc is servable (fileKey/
        // fileData, or an http(s) fileUrl — a data:/file: url is rejected 422).
        if (!pd.studentId || seen.has(pd.studentId)) continue;
        seen.add(pd.studentId);
        if (pd.fileKey || pd.fileData || (pd.fileUrl && /^https?:\/\//i.test(pd.fileUrl))) {
          pMap[pd.studentId] = `/api/students/${pd.studentId}/photo`;
        }
      }
      for (const m of reversed) {
        if (m.senderRole === "student" && !m.senderAvatarUrl && m.senderId && sidMap[m.senderId]) {
          (m as any).senderAvatarUrl = pMap[sidMap[m.senderId]] || null;
        }
      }
    }
  }

  const [convMeta] = await db
    .select({
      readReceiptsEnabled: conversationsTable.readReceiptsEnabled,
      botEnabled: conversationsTable.botEnabled,
      needsHuman: conversationsTable.needsHuman,
    })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId))
    .limit(1);

  res.json({
    data: reversed,
    readReceiptsEnabled: convMeta?.readReceiptsEnabled ?? true,
    botEnabled: convMeta?.botEnabled ?? false,
    needsHuman: convMeta?.needsHuman ?? false,
  });
});

router.post("/conversations/:id/messages", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const conversationId = parseInt(String(req.params.id), 10);
  const userId = req.user!.id;
  const { content, channel = "internal", replyToId, metadata } = req.body;

  const hasAttachment = metadata?.attachment?.fileName;
  if ((!content || !content.trim()) && !hasAttachment) {
    res.status(400).json({ error: "Message content or attachment is required" });
    return;
  }

  if (hasAttachment) {
    const att = metadata.attachment;
    if (!att.fileUrl || typeof att.fileUrl !== "string" || !att.fileUrl.startsWith("/api/storage/objects/")) {
      res.status(400).json({ error: "Invalid attachment URL" });
      return;
    }
    if (typeof att.fileSize !== "number" || att.fileSize <= 0 || att.fileSize > 25 * 1024 * 1024) {
      res.status(400).json({ error: "Invalid attachment size" });
      return;
    }
  }

  const participant = await db
    .select()
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, conversationId),
        eq(conversationParticipantsTable.userId, userId)
      )
    );

  if (participant.length === 0) {
    res.status(403).json({ error: "Not a participant" });
    return;
  }

  const messageContent = content?.trim() || (hasAttachment ? `📎 ${metadata.attachment.fileName}` : "");

  let message;
  try {
    message = await persistInternalMessage({
      conversationId, senderId: userId, content: messageContent, channel,
      replyToId, metadata: metadata || {}, attachment: hasAttachment ? metadata.attachment : null,
      markSenderRead: true,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.startsWith("MESSAGE_ATTACHMENT_") || code === "MESSAGE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(code === "MESSAGE_ATTACHMENT_NOT_FOUND" ? 400 : 409).json({ error: "Attachment is missing, changed, or already used" });
      return;
    }
    throw error;
  }

  const otherParticipants = await db
    .select({ userId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(
      and(
        eq(conversationParticipantsTable.conversationId, conversationId),
        sql`${conversationParticipantsTable.userId} != ${userId}`
      )
    );

  const senderName = req.user!.firstName + " " + req.user!.lastName;
  const recipientUsers = otherParticipants.length > 0
    ? await db.select({ id: usersTable.id, role: usersTable.role }).from(usersTable).where(inArray(usersTable.id, otherParticipants.map(p => p.userId)))
    : [];
  const recipientRoleMap = new Map(recipientUsers.map(u => [u.id, u.role]));
  const studentRecipientIds = otherParticipants.filter(p => recipientRoleMap.get(p.userId) === "student").map(p => p.userId);
  const agentRecipientIds = otherParticipants.filter(p => AGENT_ROLE_LIST.includes(recipientRoleMap.get(p.userId) || "")).map(p => p.userId);
  const staffRecipientIds = otherParticipants.filter(p => {
    const role = recipientRoleMap.get(p.userId) || "";
    return role !== "student" && !AGENT_ROLE_LIST.includes(role);
  }).map(p => p.userId);
  const messageDispatchBase = {
    event: "message.new",
    title: `New message from ${senderName}`,
    body: messageContent.substring(0, 150),
    icon: "message-circle",
    actorUserId: userId,
    templateVars: { senderName },
    data: { conversationId, messageId: message.id },
  };
  if (staffRecipientIds.length > 0) {
    await dispatchNotification({ ...messageDispatchBase, actionUrl: `/staff/messages?tab=internal&conversation=${conversationId}`, recipientUserIds: staffRecipientIds });
  }
  if (studentRecipientIds.length > 0) {
    await dispatchNotification({ ...messageDispatchBase, actionUrl: `/student/messages?conversation=${conversationId}`, recipientUserIds: studentRecipientIds });
  }
  if (agentRecipientIds.length > 0) {
    await dispatchNotification({ ...messageDispatchBase, actionUrl: `/agent/messages?conversation=${conversationId}`, recipientUserIds: agentRecipientIds });
  }

  const MENTION_RE = /@\[([^\]]*)\]\((\d+)\)/g;
  const mentionedIds = new Set<number>();
  let mentionMatch: RegExpExecArray | null;
  while ((mentionMatch = MENTION_RE.exec(messageContent)) !== null) {
    const uid = parseInt(mentionMatch[2], 10);
    if (uid && uid !== userId) mentionedIds.add(uid);
  }
  for (const mentionedUserId of mentionedIds) {
    const mentionedRole = recipientRoleMap.get(mentionedUserId);
    // A mention must never grant access to somebody outside the conversation.
    if (!mentionedRole) continue;
    const mentionActionUrl = mentionedRole === "student"
      ? `/student/messages?conversation=${conversationId}`
      : AGENT_ROLE_LIST.includes(mentionedRole)
        ? `/agent/messages?conversation=${conversationId}`
        : `/staff/messages?tab=internal&conversation=${conversationId}`;
    try {
      await dispatchNotification({
        event: "message.mention",
        title: `${senderName} mentioned you`,
        body: messageContent.substring(0, 150),
        icon: "at-sign",
        actionUrl: mentionActionUrl,
        actorUserId: userId,
        recipientUserIds: [mentionedUserId],
        templateVars: { senderName },
        data: { conversationId, messageId: message.id },
      });
    } catch (err) {
      console.error("[MESSAGES] mention dispatch error:", err);
    }
  }

  res.status(201).json(message);
  if (content?.trim()) {
    void maybeAutoReply({
      conversationId,
      inboundMessageId: message.id,
    }).catch((error) => {
      console.error(`[MESSAGES] internal AI reply failed for conversation #${conversationId}:`, error);
    });
  }
});

router.get("/conversations/:id/participants", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const conversationId = parseInt(String(req.params.id), 10);
  const userId = req.user!.id;

  const [membership] = await db
    .select()
    .from(conversationParticipantsTable)
    .where(and(
      eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.userId, userId)
    ))
    .limit(1);

  if (!membership) {
    res.status(403).json({ error: "Not a participant of this conversation" });
    return;
  }

  const participants = await db
    .select({
      userId: conversationParticipantsTable.userId,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      avatarUrl: usersTable.avatarUrl,
      role: usersTable.role,
      email: usersTable.email,
      joinedAt: conversationParticipantsTable.joinedAt,
      lastReadAt: conversationParticipantsTable.lastReadAt,
    })
    .from(conversationParticipantsTable)
    .innerJoin(usersTable, eq(conversationParticipantsTable.userId, usersTable.id))
    .where(eq(conversationParticipantsTable.conversationId, conversationId));

  res.json({ data: participants });
});

router.patch("/conversations/:id/read-receipts", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const conversationId = parseInt(String(req.params.id), 10);
  const userId = req.user!.id;

  const [membership] = await db
    .select({ id: conversationParticipantsTable.id })
    .from(conversationParticipantsTable)
    .where(and(
      eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.userId, userId)
    ))
    .limit(1);

  if (!membership) {
    res.status(403).json({ error: "Not a participant of this conversation" });
    return;
  }

  const [conv] = await db
    .select({ readReceiptsEnabled: conversationsTable.readReceiptsEnabled })
    .from(conversationsTable)
    .where(eq(conversationsTable.id, conversationId))
    .limit(1);

  if (!conv) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  const [updated] = await db
    .update(conversationsTable)
    .set({ readReceiptsEnabled: !conv.readReceiptsEnabled })
    .where(eq(conversationsTable.id, conversationId))
    .returning({ readReceiptsEnabled: conversationsTable.readReceiptsEnabled });

  res.json({ readReceiptsEnabled: updated.readReceiptsEnabled });
});

router.get("/users-search", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES), async (req, res): Promise<void> => {
  const { search, limit = "20" } = req.query as Record<string, string>;
  const user = req.user!;
  const isAdminUser = (ADMIN_ROLES as readonly string[]).includes(user.role);

  const conditions = [eq(usersTable.isActive, true)];
  if (search) {
    conditions.push(
      or(
        ilike(usersTable.firstName, `%${search}%`),
        ilike(usersTable.lastName, `%${search}%`),
        ilike(usersTable.email, `%${search}%`)
      )!
    );
  }

  if (!isAdminUser) {
    const visibleIds = await getVisibleUserIdsForStaff(user.id);
    if (visibleIds.length > 0) {
      conditions.push(inArray(usersTable.id, visibleIds));
    } else {
      conditions.push(eq(usersTable.id, user.id));
    }
  }

  conditions.push(ne(usersTable.id, user.id));

  const users = await db
    .select({
      id: usersTable.id,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
      role: usersTable.role,
      avatarUrl: usersTable.avatarUrl,
    })
    .from(usersTable)
    .where(and(...conditions))
    .limit(parseInt(limit, 10))
    .orderBy(usersTable.firstName);

  res.json({ data: users });
});

router.post("/broadcasts", requireAuth, requireRole("super_admin", "admin"), requireEmailAutomationHuman, async (req, res): Promise<void> => {
  const { title, content, channel = "internal", targetAudience = "all", targetRoles } = req.body;
  const userId = req.user!.id;

  if(typeof title!=="string"||!title.trim()||title.length>200||typeof content!=="string"||!content.trim()||content.length>10000||channel!=="internal"||!["all","role"].includes(targetAudience)||(targetAudience==="role"&&(!Array.isArray(targetRoles)||!targetRoles.length||targetRoles.length>11||targetRoles.some((role:unknown)=>typeof role!=="string"||!["super_admin","admin","manager","staff","consultant","editor","accountant","agent","sub_agent","agent_staff","student"].includes(role))))){
    res.status(400).json({ error: "Title and content are required" });
    return;
  }

  let conditions: any[] = [eq(usersTable.isActive, true), isNull(usersTable.deletedAt)];
  const visibleBranches = await getVisibleBranchIds(userId,req.user!.role,req.user);
  if(visibleBranches !== null){if(!visibleBranches.length){res.status(403).json({error:"Broadcast branch scope required"});return;}conditions.push(inArray(usersTable.branchId,visibleBranches));}
  if (targetAudience === "role" && targetRoles?.length > 0) {
    conditions.push(inArray(usersTable.role, targetRoles));
  }

  const recipients = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(...conditions));

  const [broadcast] = await db
    .insert(broadcastsTable)
    .values({
      title,
      content,
      channel,
      targetAudience,
      targetRoles: targetRoles || [],
      status: "sent",
      sentAt: new Date(),
      sentById: userId,
      recipientCount: recipients.length,
    })
    .returning();

  await dispatchNotification({event:"system.broadcast",title,body:content,actorUserId:userId,
    recipientUserIds:recipients.map(r=>r.id),data:{broadcastId:broadcast.id,channel,targetRoles:targetAudience==="role"?targetRoles:[],recipientBranchIds:visibleBranches}});

  await logAudit(userId, "send_broadcast", "broadcast", broadcast.id, { recipientCount: recipients.length, channel }, req.ip);
  res.status(201).json({ ...broadcast, recipientCount: recipients.length });
});

router.get("/broadcasts", requireAuth, requireRole(...ADMIN_ROLES), async (_req, res): Promise<void> => {
  const broadcasts = await db
    .select({
      id: broadcastsTable.id,
      title: broadcastsTable.title,
      content: broadcastsTable.content,
      channel: broadcastsTable.channel,
      targetAudience: broadcastsTable.targetAudience,
      targetRoles: broadcastsTable.targetRoles,
      status: broadcastsTable.status,
      sentAt: broadcastsTable.sentAt,
      recipientCount: broadcastsTable.recipientCount,
      senderFirstName: usersTable.firstName,
      senderLastName: usersTable.lastName,
      createdAt: broadcastsTable.createdAt,
    })
    .from(broadcastsTable)
    .leftJoin(usersTable, eq(broadcastsTable.sentById, usersTable.id))
    .orderBy(desc(broadcastsTable.createdAt))
    .limit(50);

  res.json({ data: broadcasts });
});

/* ─── QUICK CONTACT ────────────────────────────────────────── */

function escapeEmailText(value: unknown): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  };
  return String(value ?? "")
    .replace(/[&<>"']/g, character => entities[character] || character)
    .replace(/\n/g, "<br>");
}

async function createQuickContactConversation(
  userId: number, title: string, channel: string, status: string,
  content: string, metadata: Record<string, any>, recipientUserId?: number | null
) {
  if (recipientUserId && channel === "internal") {
    const existingParticipations = await db
      .select({ conversationId: conversationParticipantsTable.conversationId })
      .from(conversationParticipantsTable)
      .where(eq(conversationParticipantsTable.userId, userId));
    for (const e of existingParticipations) {
      const conv = await db.select().from(conversationsTable).where(
        and(eq(conversationsTable.id, e.conversationId), eq(conversationsTable.type, "direct"))
      );
      if (conv.length > 0) {
        const otherP = await db.select().from(conversationParticipantsTable).where(
          and(eq(conversationParticipantsTable.conversationId, e.conversationId), eq(conversationParticipantsTable.userId, recipientUserId))
        );
        if (otherP.length > 0) {
          await db.insert(messagesTable).values({ conversationId: conv[0].id, senderId: userId, content, channel, status, metadata });
          await db.update(conversationsTable)
            .set({ lastMessageAt: new Date(), lastMessagePreview: content.substring(0, 200) })
            .where(eq(conversationsTable.id, conv[0].id));
          return conv[0];
        }
      }
    }
  }

  const [conv] = await db
    .insert(conversationsTable)
    .values({ type: "direct", title, createdById: userId })
    .returning();
  await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId });
  if (recipientUserId && recipientUserId !== userId) {
    await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId: recipientUserId });
  }
  await db.insert(messagesTable).values({
    conversationId: conv.id, senderId: userId, content,
    channel, status, metadata,
  });
  await db.update(conversationsTable)
    .set({ lastMessageAt: new Date(), lastMessagePreview: content.substring(0, 200) })
    .where(eq(conversationsTable.id, conv.id));
  return conv;
}

router.post("/quick-contact", requireAuth, requireRole(...STAFF_ROLES, ...ADMIN_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const { channel, recipientName, recipientEmail, recipientPhone, subject, message, entityType, entityId } = req.body;
  const agentActor = isAgentRole(req.user!.role);
  let tenantRecipientEmail: string | null = null;
  let tenantRecipientUserId: number | null = null;

  if (!channel || !message) {
    res.status(400).json({ error: "channel and message are required" });
    return;
  }
  if (!agentActor && channel === "email" && !recipientEmail) {
    res.status(400).json({ error: "recipientEmail is required for email channel" });
    return;
  }
  if (!agentActor && channel === "whatsapp" && !recipientPhone) {
    res.status(400).json({ error: "recipientPhone is required for WhatsApp channel" });
    return;
  }

  if (agentActor) {
    const numericEntityId = Number(entityId);
    const visibleAgentIds = await getAgentVisibleIds(userId, req.user!.role);
    let ownerAgentId: number | null = null;
    if (entityType === "lead") {
      const [row] = await db.select({
        agentId: leadsTable.agentId,
        convertedStudentId: leadsTable.convertedStudentId,
        email: leadsTable.email,
      }).from(leadsTable).where(eq(leadsTable.id, numericEntityId));
      ownerAgentId = row?.agentId ?? null;
      tenantRecipientEmail = row?.email ?? null;
      if (row?.convertedStudentId) {
        const [student] = await db.select({ userId: studentsTable.userId, email: studentsTable.email })
          .from(studentsTable).where(eq(studentsTable.id, row.convertedStudentId));
        tenantRecipientUserId = student?.userId ?? null;
        tenantRecipientEmail = student?.email ?? tenantRecipientEmail;
      } else if (row?.email) {
        const [recipient] = await db.select({ id: usersTable.id }).from(usersTable)
          .where(eq(usersTable.email, row.email));
        tenantRecipientUserId = recipient?.id ?? null;
      }
    } else if (entityType === "student") {
      const [row] = await db.select({
        agentId: studentsTable.agentId,
        userId: studentsTable.userId,
        email: studentsTable.email,
      }).from(studentsTable).where(eq(studentsTable.id, numericEntityId));
      ownerAgentId = row?.agentId ?? null;
      tenantRecipientUserId = row?.userId ?? null;
      tenantRecipientEmail = row?.email ?? null;
    } else if (entityType === "application") {
      const [row] = await db.select({
        agentId: applicationsTable.agentId,
        studentId: applicationsTable.studentId,
      }).from(applicationsTable).where(eq(applicationsTable.id, numericEntityId));
      const [student] = row?.studentId
        ? await db.select({ agentId: studentsTable.agentId, userId: studentsTable.userId, email: studentsTable.email })
          .from(studentsTable).where(eq(studentsTable.id, row.studentId))
        : [];
      ownerAgentId = row?.agentId ?? student?.agentId ?? null;
      tenantRecipientUserId = student?.userId ?? null;
      tenantRecipientEmail = student?.email ?? null;
    } else if (entityType === "agent") {
      ownerAgentId = numericEntityId;
      const [row] = await db.select({ userId: agentsTable.userId, email: agentsTable.email })
        .from(agentsTable).where(eq(agentsTable.id, numericEntityId));
      tenantRecipientUserId = row?.userId ?? null;
      tenantRecipientEmail = row?.email ?? null;
    }
    if (!Number.isSafeInteger(numericEntityId) || !ownerAgentId || !visibleAgentIds.includes(ownerAgentId)) {
      res.status(404).json({ error: "entity_not_found" });
      return;
    }
    if (channel === "instagram") {
      res.status(403).json({ error: "channel_not_enabled", channel });
      return;
    }
    if (channel === "email" || channel === "whatsapp") {
      const agent = await getAgentRecord(userId, req.user!.role);
      const features = agent ? resolveAgentFeatures(agent.planTier, agent.featureOverrides) : null;
      const featureEnabled = channel === "email" ? features?.email_integration : features?.whatsapp_integration;
      const [integration] = agent ? await db.select().from(agentIntegrationsTable).where(and(
        eq(agentIntegrationsTable.agentId, agent.id),
        eq(agentIntegrationsTable.kind, channel),
        eq(agentIntegrationsTable.isEnabled, true),
      )) : [];
      if (!featureEnabled || !integration) {
        res.status(403).json({ error: "channel_not_enabled", channel });
        return;
      }
    }
  }

  // ── WhatsApp / Instagram → real dispatch through an existing inbox
  // conversation (Zernio-hosted). No silent "queued" state: either the
  // message is actually sent, or the caller gets a machine-readable error
  // code the UI can translate.
  if (channel === "whatsapp" || channel === "instagram") {
    try {
      // 0) Entity is mandatory for real dispatch and every lookup below is
      //    re-derived from the DB record — the client-provided phone is never
      //    used to select a contact (IDOR guard).
      const numericEntityId = entityId ? parseInt(String(entityId), 10) : NaN;
      if (!entityType || !numericEntityId) {
        res.status(400).json({ error: "entity_required", channel });
        return;
      }

      const contactConds: any[] = [];
      // Agent-source scope: non-admin staff may not touch agent-sourced records.
      let entityAgentId: number | null | undefined = undefined;
      // Entity's own stored phone — the ONLY phone allowed for the WhatsApp
      // contact fallback.
      let entityPhoneE164: string | null = null;

      if (entityType === "lead") {
        const [row] = await db
          .select({ agentId: leadsTable.agentId, phoneE164: leadsTable.phoneE164, phone: leadsTable.phone })
          .from(leadsTable)
          .where(eq(leadsTable.id, numericEntityId));
        if (!row) { res.status(404).json({ error: "entity_not_found", channel }); return; }
        entityAgentId = row.agentId;
        entityPhoneE164 = row.phoneE164 || (row.phone ? toE164(String(row.phone)) : null);
        contactConds.push(eq(externalContactsTable.leadId, numericEntityId));
      } else if (entityType === "student") {
        const [row] = await db
          .select({ agentId: studentsTable.agentId, phoneE164: studentsTable.phoneE164, phone: studentsTable.phone })
          .from(studentsTable)
          .where(eq(studentsTable.id, numericEntityId));
        if (!row) { res.status(404).json({ error: "entity_not_found", channel }); return; }
        entityAgentId = row.agentId;
        entityPhoneE164 = row.phoneE164 || (row.phone ? toE164(String(row.phone)) : null);
        contactConds.push(eq(externalContactsTable.studentId, numericEntityId));
      } else if (entityType === "agent") {
        const [row] = await db
          .select({ phoneE164: agentsTable.phoneE164, phone: agentsTable.phone })
          .from(agentsTable)
          .where(eq(agentsTable.id, numericEntityId));
        if (!row) { res.status(404).json({ error: "entity_not_found", channel }); return; }
        entityPhoneE164 = row.phoneE164 || (row.phone ? toE164(String(row.phone)) : null);
        contactConds.push(eq(externalContactsTable.agentId, numericEntityId));
      } else if (entityType === "application") {
        const [app] = await db
          .select({ studentId: applicationsTable.studentId, agentId: applicationsTable.agentId })
          .from(applicationsTable)
          .where(eq(applicationsTable.id, numericEntityId));
        if (!app?.studentId) { res.status(404).json({ error: "entity_not_found", channel }); return; }
        entityAgentId = app.agentId;
        const [stu] = await db
          .select({ agentId: studentsTable.agentId, phoneE164: studentsTable.phoneE164, phone: studentsTable.phone })
          .from(studentsTable)
          .where(eq(studentsTable.id, app.studentId));
        if (entityAgentId == null) entityAgentId = stu?.agentId ?? null;
        entityPhoneE164 = stu?.phoneE164 || (stu?.phone ? toE164(String(stu.phone)) : null);
        contactConds.push(eq(externalContactsTable.studentId, app.studentId));
      } else {
        res.status(400).json({ error: "entity_required", channel });
        return;
      }

      if (entityAgentId !== undefined && isAgentSourcedAndBlockedForStaff(req.user!, entityAgentId)) {
        res.status(404).json({ error: "entity_not_found", channel });
        return;
      }

      if (agentActor) {
        if (channel !== "whatsapp" || !entityPhoneE164) {
          res.status(400).json({ error: channel === "whatsapp" ? "recipient_phone_missing" : "channel_not_enabled", channel });
          return;
        }
        const agent = await getAgentRecord(userId, req.user!.role);
        const [integration] = agent ? await db.select().from(agentIntegrationsTable).where(and(
          eq(agentIntegrationsTable.agentId, agent.id),
          eq(agentIntegrationsTable.kind, "whatsapp"),
          eq(agentIntegrationsTable.isEnabled, true),
        )) : [];
        const config = integration ? decryptConfig((integration.config as Record<string, any>) || {}) : {};
        if (!config.phoneNumberId || !config.accessToken) {
          res.status(409).json({ error: "channel_not_ready", channel });
          return;
        }
        const result = await sendWhatsAppText({
          config: {
            phoneNumberId: String(config.phoneNumberId),
            accessToken: String(config.accessToken),
            businessAccountId: config.businessAccountId ? String(config.businessAccountId) : undefined,
          },
          toPhoneE164: entityPhoneE164,
          text: String(message),
        });
        if (!result.ok) {
          res.status(502).json({ error: "whatsapp_send_failed", detail: result.error || null, channel });
          return;
        }
        if (result.simulated) {
          const simulated = await createQuickContactConversation(
            userId,
            `WhatsApp to ${recipientName}`,
            "whatsapp",
            "queued",
            String(message),
            {
              entityType,
              entityId,
              recipientName,
              tenantAgentId: agent?.id,
              simulated: true,
            },
            tenantRecipientUserId,
          );
          await logAudit(userId, "quick_contact", entityType, entityId, {
            channel,
            recipientName,
            tenantAgentId: agent?.id,
            liveIntegrationsDisabled: true,
          }, req.ip);
          res.json({
            success: true,
            conversationId: simulated.id,
            dispatched: false,
            simulated: true,
          });
          return;
        }
        await logAudit(userId, "quick_contact", entityType, entityId, {
          channel,
          recipientName,
          tenantAgentId: agent?.id,
          providerMessageId: result.externalMessageId || null,
        }, req.ip);
        res.json({ success: true, dispatched: true, providerMessageId: result.externalMessageId || null });
        return;
      }

      // WhatsApp fallback: match by the ENTITY's stored E.164 phone when no
      // entity link exists on the contact row. Never the client-typed phone.
      if (channel === "whatsapp" && entityPhoneE164) {
        contactConds.push(eq(externalContactsTable.phoneE164, entityPhoneE164));
      }

      let conv: typeof conversationsTable.$inferSelect | null = null;
      let zernioExternalAccountId: string | null = null;
      if (contactConds.length > 0) {
        const contacts = await db
          .select({ id: externalContactsTable.id })
          .from(externalContactsTable)
          .where(and(
            eq(externalContactsTable.channel, channel),
            contactConds.length === 1 ? contactConds[0] : or(...contactConds),
          ));
        const contactIds = contacts.map(c => c.id);
        if (contactIds.length > 0) {
          // 2) Find the most recent Zernio-hosted conversation for the contact.
          const rows = await db
            .select({
              conv: conversationsTable,
              externalAccountId: channelAccountsTable.externalAccountId,
            })
            .from(conversationsTable)
            .innerJoin(channelAccountsTable, eq(conversationsTable.channelAccountId, channelAccountsTable.id))
            .where(and(
              inArray(conversationsTable.externalContactId, contactIds),
              eq(conversationsTable.channel, channel),
              eq(channelAccountsTable.provider, "zernio"),
              sql`${conversationsTable.externalThreadId} IS NOT NULL`,
            ))
            .orderBy(desc(conversationsTable.lastMessageAt))
            .limit(1);
          if (rows.length > 0 && rows[0].externalAccountId) {
            conv = rows[0].conv;
            zernioExternalAccountId = rows[0].externalAccountId;
          }
        }
      }

      if (!conv || !zernioExternalAccountId) {
        res.status(409).json({ error: "no_zernio_conversation", channel });
        return;
      }

      // 3) 24h free-text window (WhatsApp and Instagram both enforce it).
      if (!isWithin24hWindow(conv.lastInboundAt)) {
        res.status(409).json({ error: "outside_24h_window", conversationId: conv.id, channel });
        return;
      }

      // 4) Real dispatch — same helper the inbox reply route uses.
      const result = await sendZernioConversationMessage({
        conv: {
          id: conv.id,
          channel: conv.channel,
          externalThreadId: conv.externalThreadId,
          assignedToId: conv.assignedToId ?? null,
          unmatched: conv.unmatched,
        },
        externalAccountId: zernioExternalAccountId,
        senderId: userId,
        content: String(message),
      });

      if (!result.ok) {
        res.status(502).json({
          error: "zernio_send_failed",
          detail: result.error || null,
          conversationId: conv.id,
          channel,
        });
        return;
      }

      await logAudit(userId, "quick_contact", entityType, entityId, { channel, recipientName, conversationId: conv.id }, req.ip);
      res.json({ success: true, conversationId: conv.id, dispatched: true });
    } catch (err: any) {
      console.error("Quick contact zernio error:", err);
      res.status(500).json({ error: "Failed to send message" });
    }
    return;
  }

  try {
    const entityLabel = entityType ? entityType.charAt(0).toUpperCase() + entityType.slice(1) : "Contact";
    let conv;
    let note: string | undefined;

    let recipientUserId: number | null = agentActor ? tenantRecipientUserId : null;
    if (!agentActor && entityType === "student" && entityId) {
      const [s] = await db.select({ userId: studentsTable.userId }).from(studentsTable).where(eq(studentsTable.id, parseInt(String(entityId), 10)));
      if (s?.userId) recipientUserId = s.userId;
    } else if (!agentActor && entityType === "lead" && entityId && recipientEmail) {
      const [u] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.email, recipientEmail));
      if (u) recipientUserId = u.id;
    }

    if (agentActor && channel === "internal") {
      if (!recipientUserId) {
        res.status(409).json({ error: "internal_recipient_unavailable" });
        return;
      }
      const allowedContacts = await getAgentContactUserIds(userId, req.user!.role);
      if (!allowedContacts.has(recipientUserId)) {
        res.status(403).json({ error: "internal_recipient_forbidden" });
        return;
      }
    }

    if (agentActor && channel === "email") {
      const agent = await getAgentRecord(userId, req.user!.role);
      const [integration] = agent ? await db.select().from(agentIntegrationsTable).where(and(
        eq(agentIntegrationsTable.agentId, agent.id),
        eq(agentIntegrationsTable.kind, "email"),
        eq(agentIntegrationsTable.isEnabled, true),
      )) : [];
      const config = integration ? decryptConfig((integration.config as Record<string, any>) || {}) : {};
      if (!config.host || !config.username || !config.password || !tenantRecipientEmail) {
        res.status(409).json({ error: "channel_not_ready", channel });
        return;
      }
      let dispatched = false;
      try {
        dispatched = await sendTenantEmail({
          host: String(config.host),
          port: Number(config.port) || 587,
          username: String(config.username),
          password: String(config.password),
          fromEmail: String(config.fromEmail || config.username),
          fromName: String(config.fromName || agent?.companyName || "Agency"),
        }, tenantRecipientEmail, {
          subject: String(subject || `Message from ${agent?.companyName || "your agency"}`),
          html: `<p>${escapeEmailText(message)}</p>`,
          text: String(message),
        });
      } catch (error) {
        res.status(400).json({
          error: error instanceof Error ? error.message : "tenant_email_delivery_failed",
          channel,
        });
        return;
      }
      const sentConversation = await createQuickContactConversation(
        userId,
        `Email to ${recipientName}: ${subject || "(no subject)"}`,
        "email",
        dispatched ? "sent" : "queued",
        message,
        { entityType, entityId, recipientName, recipientEmail: tenantRecipientEmail, subject, tenantAgentId: agent?.id },
        recipientUserId,
      );
      await logAudit(userId, "quick_contact", entityType, entityId, { channel, recipientName, tenantAgentId: agent?.id }, req.ip);
      res.json({ success: true, conversationId: sentConversation.id, dispatched });
      return;
    }

    if (channel === "internal") {
      const title = `${entityLabel}: ${recipientName}`;
      conv = await createQuickContactConversation(
        userId, title, "internal", "sent", message,
        { entityType, entityId, recipientName, recipientEmail, recipientPhone },
        recipientUserId
      );
      if (recipientUserId && recipientUserId !== userId) {
        const [recipient] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, recipientUserId));
        const actionUrl = recipient?.role === "student"
          ? `/student/messages?conversation=${conv.id}`
          : recipient?.role && AGENT_ROLE_LIST.includes(recipient.role)
            ? `/agent/messages?conversation=${conv.id}`
            : `/staff/messages?tab=internal&conversation=${conv.id}`;
        const senderName = `${req.user!.firstName} ${req.user!.lastName}`.trim();
        await dispatchNotification({
          event: "message.new",
          title: `New message from ${senderName}`,
          body: String(message).substring(0, 150),
          icon: "message-circle",
          actionUrl,
          actorUserId: userId,
          recipientUserIds: [recipientUserId],
          templateVars: { senderName },
          data: { conversationId: conv.id },
        });
      }
    } else if (channel === "email") {
      const title = `Email to ${recipientName}: ${subject || "(no subject)"}`;
      conv = await createQuickContactConversation(
        userId, title, "email", "queued", message,
        { entityType, entityId, recipientName, recipientEmail, subject },
        recipientUserId
      );
      note = "Email queued for delivery";
    } else {
      res.status(400).json({ error: "Unsupported channel" });
      return;
    }

    await logAudit(userId, "quick_contact", entityType, entityId, { channel, recipientName }, req.ip);
    res.json({ success: true, conversationId: conv.id, ...(note ? { note } : {}) });
  } catch (err: any) {
    console.error("Quick contact error:", err);
    res.status(500).json({ error: "Failed to send message" });
  }
});

/* ─── QUICK-CONTACT WINDOW CHECK ────────────────────────────── */

/**
 * GET /api/quick-contact/window
 * Returns the 24-hour WhatsApp reply-window status for an entity so the UI can
 * decide whether to show a free-text input or the template picker before the
 * user even tries to send.
 */
router.get(
  "/quick-contact/window",
  requireAuth,
  requireRole(...STAFF_ROLES, ...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const { entityType, entityId: rawId } = req.query as Record<string, string>;
    const entityId = parseInt(rawId || "", 10);

    if (!entityType || !entityId) {
      res.status(400).json({ error: "entityType and entityId are required" });
      return;
    }

    try {
      const contactConds: any[] = [];
      let entityAgentId: number | null | undefined;

      if (entityType === "lead") {
        const [row] = await db
          .select({ agentId: leadsTable.agentId })
          .from(leadsTable)
          .where(eq(leadsTable.id, entityId));
        if (!row) { res.json({ hasConversation: false, isWithin24h: false }); return; }
        entityAgentId = row.agentId;
        contactConds.push(eq(externalContactsTable.leadId, entityId));
      } else if (entityType === "student") {
        const [row] = await db
          .select({ agentId: studentsTable.agentId })
          .from(studentsTable)
          .where(eq(studentsTable.id, entityId));
        if (!row) { res.json({ hasConversation: false, isWithin24h: false }); return; }
        entityAgentId = row.agentId;
        contactConds.push(eq(externalContactsTable.studentId, entityId));
      } else if (entityType === "agent") {
        contactConds.push(eq(externalContactsTable.agentId, entityId));
      } else if (entityType === "application") {
        const [app] = await db
          .select({ studentId: applicationsTable.studentId, agentId: applicationsTable.agentId })
          .from(applicationsTable)
          .where(eq(applicationsTable.id, entityId));
        if (!app?.studentId) { res.json({ hasConversation: false, isWithin24h: false }); return; }
        entityAgentId = app.agentId;
        contactConds.push(eq(externalContactsTable.studentId, app.studentId));
      } else {
        res.json({ hasConversation: false, isWithin24h: false });
        return;
      }

      if (entityAgentId !== undefined && isAgentSourcedAndBlockedForStaff(req.user!, entityAgentId)) {
        res.json({ hasConversation: false, isWithin24h: false });
        return;
      }

      if (contactConds.length === 0) {
        res.json({ hasConversation: false, isWithin24h: false });
        return;
      }

      const contacts = await db
        .select({ id: externalContactsTable.id })
        .from(externalContactsTable)
        .where(and(
          eq(externalContactsTable.channel, "whatsapp"),
          contactConds.length === 1 ? contactConds[0] : or(...contactConds),
        ));

      const contactIds = contacts.map(c => c.id);
      if (contactIds.length === 0) {
        res.json({ hasConversation: false, isWithin24h: false });
        return;
      }

      const rows = await db
        .select({
          id: conversationsTable.id,
          lastInboundAt: conversationsTable.lastInboundAt,
        })
        .from(conversationsTable)
        .innerJoin(channelAccountsTable, eq(conversationsTable.channelAccountId, channelAccountsTable.id))
        .where(and(
          inArray(conversationsTable.externalContactId, contactIds),
          eq(conversationsTable.channel, "whatsapp"),
          eq(channelAccountsTable.provider, "zernio"),
          sql`${conversationsTable.externalThreadId} IS NOT NULL`,
        ))
        .orderBy(desc(conversationsTable.lastMessageAt))
        .limit(1);

      if (rows.length === 0) {
        res.json({ hasConversation: false, isWithin24h: false });
        return;
      }

      const conv = rows[0];
      res.json({
        hasConversation: true,
        isWithin24h: isWithin24hWindow(conv.lastInboundAt),
        conversationId: conv.id,
      });
    } catch (err: any) {
      console.error("[quick-contact/window]", err);
      res.status(500).json({ error: "Failed to check window status" });
    }
  },
);

/* ─── MESSAGE TEMPLATES ─────────────────────────────────────── */

router.get("/message-templates", requireAuth, requireRole(...ADMIN_ROLES, ...STAFF_ROLES), async (req, res): Promise<void> => {
  const { category, channel, language, activeOnly } = req.query as Record<string, string>;
  const conditions: any[] = [];
  if (req.query.campaign !== "crm" || !crmCampaignUatEnabled()) {
    conditions.push(sql`${messageTemplatesTable.externalTemplateName} IS DISTINCT FROM ${CRM_UAT_WHATSAPP_TEMPLATE}
      AND ${messageTemplatesTable.externalTemplateName} IS DISTINCT FROM ${CRM_UAT_EMAIL_TEMPLATE}`);
  }
  if (category) conditions.push(eq(messageTemplatesTable.category, category));
  if (channel && channel !== "all") conditions.push(
    or(eq(messageTemplatesTable.channel, channel), eq(messageTemplatesTable.channel, "all"))
  );
  if (language) conditions.push(eq(messageTemplatesTable.language, language));
  if (activeOnly === "true") conditions.push(eq(messageTemplatesTable.isActive, true));

  const templates = await db
    .select({
      id: messageTemplatesTable.id,
      name: messageTemplatesTable.name,
      category: messageTemplatesTable.category,
      subject: messageTemplatesTable.subject,
      content: messageTemplatesTable.content,
      channel: messageTemplatesTable.channel,
      language: messageTemplatesTable.language,
      variables: messageTemplatesTable.variables,
      isActive: messageTemplatesTable.isActive,
      externalTemplateName: messageTemplatesTable.externalTemplateName,
      approvalStatus: messageTemplatesTable.approvalStatus,
      createdById: messageTemplatesTable.createdById,
      createdAt: messageTemplatesTable.createdAt,
      updatedAt: messageTemplatesTable.updatedAt,
      creatorFirstName: usersTable.firstName,
      creatorLastName: usersTable.lastName,
      isVersionedEmail: sql<boolean>`exists(select 1 from message_template_email_versions ev where ev.template_id=${messageTemplatesTable.id})`,
    })
    .from(messageTemplatesTable)
    .leftJoin(usersTable, eq(messageTemplatesTable.createdById, usersTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(messageTemplatesTable.category, messageTemplatesTable.name);

  res.json({ data: templates });
});

router.post("/message-templates", requireAuth, requireRole(...ADMIN_ROLES, ...STAFF_ROLES), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const { name, category, subject, content, channel, language, variables } = req.body;

  if (!name || !content) {
    res.status(400).json({ error: "Name and content are required" });
    return;
  }

  const [template] = await db.transaction(async (tx) => {
    const [template] = await tx.insert(messageTemplatesTable)
    .values({
      name, content,
      category: category || "general",
      subject: subject || null,
      channel: channel || "all",
      language: language || "en",
      variables: variables || [],
      createdById: userId,
    })
    .returning();
    await writeAuditInTransaction(tx, userId, "create_message_template", "message_template", template.id, { name, category }, req.ip);
    return [template];
  });
  res.status(201).json(template);
});

router.patch("/message-templates/:id", requireAuth, requireRole(...ADMIN_ROLES, ...STAFF_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [versioned] = await db.select({ id: emailTemplateVersionsTable.id }).from(emailTemplateVersionsTable)
    .where(eq(emailTemplateVersionsTable.templateId, id)).limit(1);
  if (versioned && (!await emailAutomationHumanAllowed(req) || Object.keys(req.body ?? {}).some(key => !["name", "category"].includes(key)))) {
    res.status(409).json({ error: "EMAIL_IMMUTABLE_VERSION_REQUIRED" }); return;
  }
  const updates: Record<string, unknown> = {};

  const allowed = ["name", "category", "subject", "content", "channel", "language", "variables", "isActive"];
  for (const key of allowed) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }

  const [template] = await db.transaction(async tx => {
    const [template] = await tx.update(messageTemplatesTable)
    .set(updates)
    .where(eq(messageTemplatesTable.id, id))
    .returning();
    if (!(!template)) await writeAuditInTransaction(tx, req.user!.id, "update_message_template", "message_template", id, updates, req.ip);
    return [template];
  });

  if (!template) {
    res.status(404).json({ error: "Template not found" });
    return;
  }


  res.json(template);
});

router.delete("/message-templates/:id", requireAuth, requireRole(...ADMIN_ROLES, ...STAFF_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [versioned] = await db.select({ id: emailTemplateVersionsTable.id }).from(emailTemplateVersionsTable)
    .where(eq(emailTemplateVersionsTable.templateId, id)).limit(1);
  if (versioned) { res.status(409).json({ error: "EMAIL_VERSIONED_TEMPLATE_CANNOT_DELETE" }); return; }
  const [deleted] = await db.transaction(async tx => {
    const [deleted] = await tx.delete(messageTemplatesTable)
    .where(eq(messageTemplatesTable.id, id))
    .returning();
    if (!(!deleted)) await writeAuditInTransaction(tx, req.user!.id, "delete_message_template", "message_template", id, { name: deleted.name }, req.ip);
    return [deleted];
  });

  if (!deleted) {
    res.status(404).json({ error: "Template not found" });
    return;
  }


  res.json({ success: true });
});

router.get("/student/conversations", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  if (req.user!.role !== "student") { res.status(403).json({ error: "Students only" }); return; }

  const myParticipations = await db
    .select({
      conversationId: conversationParticipantsTable.conversationId,
      lastReadAt: conversationParticipantsTable.lastReadAt,
    })
    .from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.userId, userId));

  if (myParticipations.length === 0) { res.json({ data: [] }); return; }

  const convIds = myParticipations.map(p => p.conversationId);
  const conversations = await db
    .select()
    .from(conversationsTable)
    .where(and(inArray(conversationsTable.id, convIds), eq(conversationsTable.channel, "internal")))
    .orderBy(desc(conversationsTable.lastMessageAt));

  const result = [];
  for (const conv of conversations) {
    const myParticipation = myParticipations.find(item => item.conversationId === conv.id);
    const participants = await db
      .select({ userId: conversationParticipantsTable.userId, firstName: usersTable.firstName, lastName: usersTable.lastName, role: usersTable.role, avatarUrl: usersTable.avatarUrl })
      .from(conversationParticipantsTable)
      .innerJoin(usersTable, eq(conversationParticipantsTable.userId, usersTable.id))
      .where(eq(conversationParticipantsTable.conversationId, conv.id));

    const lastMsg = await db.select().from(messagesTable)
      .where(eq(messagesTable.conversationId, conv.id))
      .orderBy(desc(messagesTable.createdAt)).limit(1);

    const unread = await db.select({ count: sql<number>`count(*)::int` }).from(messagesTable)
      .where(and(
        eq(messagesTable.conversationId, conv.id),
        sql`${messagesTable.senderId} IS DISTINCT FROM ${userId}`,
        myParticipation?.lastReadAt
          ? sql`${messagesTable.createdAt} > ${myParticipation.lastReadAt}`
          : sql`TRUE`,
      ));

    result.push({ ...conv, participants, lastMessage: lastMsg[0] || null, unreadCount: unread[0]?.count || 0 });
  }
  res.json({ data: result });
});

router.get("/student/conversations/:id/messages", requireAuth, async (req, res): Promise<void> => {
  if (req.user!.role !== "student") { res.status(403).json({ error: "Students only" }); return; }
  const userId = req.user!.id;
  const conversationId = parseInt(String(req.params.id), 10);
  if (isNaN(conversationId)) { res.status(400).json({ error: "Invalid conversation id" }); return; }

  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(conversationParticipantsTable.userId, userId)));
  if (participation.length === 0) { res.status(403).json({ error: "Not a participant" }); return; }

  const messages = await db.select({
    id: messagesTable.id, conversationId: messagesTable.conversationId, content: messagesTable.content,
    channel: messagesTable.channel, status: messagesTable.status, createdAt: messagesTable.createdAt,
    metadata: messagesTable.metadata,
    senderId: messagesTable.senderId, senderFirstName: usersTable.firstName, senderLastName: usersTable.lastName,
    senderRole: usersTable.role, senderAvatarUrl: usersTable.avatarUrl,
  })
    .from(messagesTable)
    // AI-authored internal replies intentionally have senderId=null. A left
    // join keeps those rows visible to the student instead of silently
    // dropping them from the thread.
    .leftJoin(usersTable, eq(messagesTable.senderId, usersTable.id))
    .where(eq(messagesTable.conversationId, conversationId))
    .orderBy(asc(messagesTable.createdAt));

  await db.update(conversationParticipantsTable)
    .set({ lastReadAt: new Date() })
    .where(and(
      eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.userId, userId),
    ));
  await db.update(notificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.type, "message.new"),
      eq(notificationsTable.isRead, false),
      sql`${notificationsTable.data}->>'conversationId' = ${String(conversationId)}`,
    ));
  invalidateNotificationCounts(userId);

  res.json({ data: messages });
});

router.post("/student/conversations", requireAuth, async (req, res): Promise<void> => {
  if (req.user!.role !== "student") { res.status(403).json({ error: "Students only" }); return; }
  const userId = req.user!.id;

  const [student] = await db.select().from(studentsTable).where(eq(studentsTable.userId, userId));
  if (!student || !student.assignedToId) { res.status(400).json({ error: "No advisor assigned" }); return; }

  const advisorId = student.assignedToId;
  const myConvs = await db.select({ conversationId: conversationParticipantsTable.conversationId })
    .from(conversationParticipantsTable).where(eq(conversationParticipantsTable.userId, userId));

  for (const mc of myConvs) {
    const [conv] = await db.select().from(conversationsTable)
      .where(and(eq(conversationsTable.id, mc.conversationId), eq(conversationsTable.type, "direct")));
    if (conv) {
      const advisorP = await db.select().from(conversationParticipantsTable)
        .where(and(eq(conversationParticipantsTable.conversationId, conv.id), eq(conversationParticipantsTable.userId, advisorId)));
      if (advisorP.length > 0) {
        res.json(conv);
        return;
      }
    }
  }

  const [conv] = await db.insert(conversationsTable).values({ type: "direct", createdById: userId }).returning();
  await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId });
  await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId: advisorId });
  res.status(201).json(conv);
});

router.post("/student/conversations/:id/messages", requireAuth, async (req, res): Promise<void> => {
  if (req.user!.role !== "student") { res.status(403).json({ error: "Students only" }); return; }
  const userId = req.user!.id;
  const conversationId = parseInt(String(req.params.id), 10);
  if (isNaN(conversationId)) { res.status(400).json({ error: "Invalid conversation id" }); return; }
  const { content, metadata } = req.body;

  const hasAttachment = metadata?.attachment?.fileName;
  if ((!content || !content.trim()) && !hasAttachment) { res.status(400).json({ error: "Message content or attachment is required" }); return; }

  if (hasAttachment) {
    const att = metadata.attachment;
    if (!att.fileUrl || typeof att.fileUrl !== "string" || !att.fileUrl.startsWith("/api/storage/objects/")) {
      res.status(400).json({ error: "Invalid attachment URL" }); return;
    }
    if (typeof att.fileSize !== "number" || att.fileSize <= 0 || att.fileSize > 25 * 1024 * 1024) {
      res.status(400).json({ error: "Invalid attachment size" }); return;
    }
  }

  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(conversationParticipantsTable.userId, userId)));
  if (participation.length === 0) { res.status(403).json({ error: "Not a participant" }); return; }

  const messageContent = content?.trim() || (hasAttachment ? `📎 ${metadata.attachment.fileName}` : "");

  let message;
  try {
    message = await persistInternalMessage({
      conversationId, senderId: userId, content: messageContent, channel: "internal",
      metadata: metadata || {}, attachment: hasAttachment ? metadata.attachment : null,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.startsWith("MESSAGE_ATTACHMENT_") || code === "MESSAGE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(code === "MESSAGE_ATTACHMENT_NOT_FOUND" ? 400 : 409).json({ error: "Attachment is missing, changed, or already used" });
      return;
    }
    throw error;
  }

  const otherParticipants = await db
    .select({ odUserId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), sql`${conversationParticipantsTable.userId} != ${userId}`));

  const senderUser = await db.select({ firstName: usersTable.firstName, lastName: usersTable.lastName }).from(usersTable).where(eq(usersTable.id, userId));
  const senderName = senderUser[0] ? `${senderUser[0].firstName} ${senderUser[0].lastName}` : "Student";
  const studentRecipientUsers = otherParticipants.length > 0
    ? await db.select({ id: usersTable.id, role: usersTable.role })
        .from(usersTable)
        .where(inArray(usersTable.id, otherParticipants.map(p => p.odUserId)))
    : [];
  const recipientRoles = new Map(studentRecipientUsers.map(recipient => [recipient.id, recipient.role]));
  const agentRecipients = otherParticipants.filter(p => AGENT_ROLE_LIST.includes(recipientRoles.get(p.odUserId) || "")).map(p => p.odUserId);
  const staffRecipients = otherParticipants.filter(p => !AGENT_ROLE_LIST.includes(recipientRoles.get(p.odUserId) || "")).map(p => p.odUserId);
  const studentDispatchBase = {
    event: "message.new",
    title: `New message from ${senderName}`,
    body: messageContent.substring(0, 150),
    icon: "message-circle",
    actorUserId: userId,
    templateVars: { senderName },
    data: { conversationId, messageId: message.id },
  };
  if (staffRecipients.length > 0) {
    await dispatchNotification({ ...studentDispatchBase, actionUrl: `/staff/messages?tab=internal&conversation=${conversationId}`, recipientUserIds: staffRecipients });
  }
  if (agentRecipients.length > 0) {
    await dispatchNotification({ ...studentDispatchBase, actionUrl: `/agent/messages?conversation=${conversationId}`, recipientUserIds: agentRecipients });
  }

  res.status(201).json(message);
  if (content?.trim()) {
    void maybeAutoReply({
      conversationId,
      inboundMessageId: message.id,
    }).catch((error) => {
      console.error(`[MESSAGES] student internal AI reply failed for conversation #${conversationId}:`, error);
    });
  }
});

const AGENT_ROLE_LIST = ["agent", "sub_agent", "agent_staff"];

async function getAgentContactUserIds(userId: number, userRole: string): Promise<Set<number>> {
  let agentRec;
  if (userRole === "agent_staff") {
    const [staffUser] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
    if (!staffUser?.managingAgentId) return new Set();
    [agentRec] = await db.select().from(agentsTable).where(eq(agentsTable.id, staffUser.managingAgentId));
  } else {
    [agentRec] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  }
  if (!agentRec) return new Set();

  const contactUserIds = new Set<number>();

  const assignedPlatformStaff = await getAgencyStaffWithLegacy(agentRec.id, agentRec.assignedStaffId ?? null);
  for (const staff of assignedPlatformStaff) contactUserIds.add(staff.userId);

  // Agency team membership stays inside the current tenant. This includes the
  // owner (for an agency staff caller) and all staff managed by this agency.
  if (agentRec.userId) contactUserIds.add(agentRec.userId);
  const ownTeam = await db.select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.managingAgentId, agentRec.id));
  for (const member of ownTeam) contactUserIds.add(member.id);

  if (agentRec.parentAgentId) {
    const [parentAgent] = await db.select({ userId: agentsTable.userId })
      .from(agentsTable)
      .where(eq(agentsTable.id, agentRec.parentAgentId));
    if (parentAgent?.userId) contactUserIds.add(parentAgent.userId);
  }

  if (userRole === "sub_agent") {
    const myStudents = await db
      .select({ userId: studentsTable.userId })
      .from(studentsTable)
      .where(and(eq(studentsTable.agentId, agentRec.id), isNull(studentsTable.deletedAt)));
    for (const s of myStudents) { if (s.userId) contactUserIds.add(s.userId); }
  } else {
    if (agentRec.assignedStaffId) {
      contactUserIds.add(agentRec.assignedStaffId);
    }
    const agentIds = [agentRec.id];
    const subAgents = await db.select({ id: agentsTable.id }).from(agentsTable).where(eq(agentsTable.parentAgentId, agentRec.id));
    for (const sa of subAgents) agentIds.push(sa.id);
    const subAgentUsers = await db.select({ userId: agentsTable.userId })
      .from(agentsTable)
      .where(eq(agentsTable.parentAgentId, agentRec.id));
    for (const subAgent of subAgentUsers) {
      if (subAgent.userId) contactUserIds.add(subAgent.userId);
    }

    const myStudents = await db
      .select({ userId: studentsTable.userId })
      .from(studentsTable)
      .where(and(inArray(studentsTable.agentId, agentIds), isNull(studentsTable.deletedAt)));
    for (const s of myStudents) { if (s.userId) contactUserIds.add(s.userId); }
  }

  contactUserIds.delete(userId);
  return contactUserIds;
}

router.get("/agent/conversations", requireAuth, requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  if (!AGENT_ROLE_LIST.includes(req.user!.role)) { res.status(403).json({ error: "Agents only" }); return; }

  const myParticipations = await db
    .select({
      conversationId: conversationParticipantsTable.conversationId,
      lastReadAt: conversationParticipantsTable.lastReadAt,
    })
    .from(conversationParticipantsTable)
    .where(eq(conversationParticipantsTable.userId, userId));

  if (myParticipations.length === 0) { res.json({ data: [] }); return; }

  const convIds = myParticipations.map(p => p.conversationId);
  const conversations = await db
    .select()
    .from(conversationsTable)
    .where(and(inArray(conversationsTable.id, convIds), eq(conversationsTable.channel, "internal")))
    .orderBy(desc(conversationsTable.lastMessageAt));

  const result = [];
  for (const conv of conversations) {
    const myParticipation = myParticipations.find(item => item.conversationId === conv.id);
    const participants = await db
      .select({ userId: conversationParticipantsTable.userId, firstName: usersTable.firstName, lastName: usersTable.lastName, role: usersTable.role, avatarUrl: usersTable.avatarUrl })
      .from(conversationParticipantsTable)
      .innerJoin(usersTable, eq(conversationParticipantsTable.userId, usersTable.id))
      .where(eq(conversationParticipantsTable.conversationId, conv.id));

    const lastMsg = await db.select().from(messagesTable)
      .where(eq(messagesTable.conversationId, conv.id))
      .orderBy(desc(messagesTable.createdAt)).limit(1);

    const unread = await db.select({ count: sql<number>`count(*)::int` }).from(messagesTable)
      .where(and(
        eq(messagesTable.conversationId, conv.id),
        sql`${messagesTable.senderId} IS DISTINCT FROM ${userId}`,
        myParticipation?.lastReadAt
          ? sql`${messagesTable.createdAt} > ${myParticipation.lastReadAt}`
          : sql`TRUE`,
      ));

    result.push({ ...conv, participants, lastMessage: lastMsg[0] || null, unreadCount: unread[0]?.count || 0 });
  }
  res.json({ data: result });
});

router.get("/agent/conversations/:id/messages", requireAuth, requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  if (!AGENT_ROLE_LIST.includes(req.user!.role)) { res.status(403).json({ error: "Agents only" }); return; }
  const userId = req.user!.id;
  const conversationId = parseInt(String(req.params.id), 10);
  if (isNaN(conversationId)) { res.status(400).json({ error: "Invalid conversation id" }); return; }

  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(conversationParticipantsTable.userId, userId)));
  if (participation.length === 0) { res.status(403).json({ error: "Not a participant" }); return; }

  const messages = await db.select({
    id: messagesTable.id, conversationId: messagesTable.conversationId, content: messagesTable.content,
    channel: messagesTable.channel, status: messagesTable.status, createdAt: messagesTable.createdAt,
    metadata: messagesTable.metadata,
    senderId: messagesTable.senderId, senderFirstName: usersTable.firstName, senderLastName: usersTable.lastName,
    senderRole: usersTable.role, senderAvatarUrl: usersTable.avatarUrl,
  })
    .from(messagesTable)
    // AI-authored internal replies intentionally have senderId=null.
    .leftJoin(usersTable, eq(messagesTable.senderId, usersTable.id))
    .where(eq(messagesTable.conversationId, conversationId))
    .orderBy(asc(messagesTable.createdAt));

  await db.update(messagesTable)
    .set({ status: "read" })
    .where(and(eq(messagesTable.conversationId, conversationId), ne(messagesTable.senderId, userId), eq(messagesTable.status, "sent")));
  await db.update(conversationParticipantsTable)
    .set({ lastReadAt: new Date() })
    .where(and(
      eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.userId, userId),
    ));
  await db.update(notificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(and(
      eq(notificationsTable.userId, userId),
      eq(notificationsTable.type, "message.new"),
      eq(notificationsTable.isRead, false),
      sql`${notificationsTable.data}->>'conversationId' = ${String(conversationId)}`,
    ));
  invalidateNotificationCounts(userId);

  res.json({ data: messages });
});

router.get("/agent/staff-contacts", requireAuth, requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  if (!AGENT_ROLE_LIST.includes(req.user!.role)) { res.status(403).json({ error: "Agents only" }); return; }
  const userId = req.user!.id;
  const userRole = req.user!.role;

  const contactUserIds = await getAgentContactUserIds(userId, userRole);

  if (contactUserIds.size === 0) { res.json({ data: [] }); return; }

  const contacts = await db
    .select({ id: usersTable.id, firstName: usersTable.firstName, lastName: usersTable.lastName, role: usersTable.role, avatarUrl: usersTable.avatarUrl, email: usersTable.email })
    .from(usersTable)
    .where(and(eq(usersTable.isActive, true), inArray(usersTable.id, Array.from(contactUserIds))))
    .orderBy(usersTable.firstName);

  res.json({ data: contacts });
});

router.post("/agent/conversations", requireAuth, requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  if (!AGENT_ROLE_LIST.includes(req.user!.role)) { res.status(403).json({ error: "Agents only" }); return; }
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const targetUserId = req.body.staffUserId || req.body.targetUserId;
  if (!targetUserId || typeof targetUserId !== "number") { res.status(400).json({ error: "targetUserId is required" }); return; }

  const [targetUser] = await db.select().from(usersTable).where(and(eq(usersTable.id, targetUserId), eq(usersTable.isActive, true)));
  if (!targetUser) { res.status(400).json({ error: "Invalid user" }); return; }

  const allowedContacts = await getAgentContactUserIds(userId, userRole);
  if (!allowedContacts.has(targetUserId)) { res.status(403).json({ error: "You cannot start a conversation with this user" }); return; }

  const myConvs = await db.select({ conversationId: conversationParticipantsTable.conversationId })
    .from(conversationParticipantsTable).where(eq(conversationParticipantsTable.userId, userId));

  for (const mc of myConvs) {
    const [conv] = await db.select().from(conversationsTable)
      .where(and(eq(conversationsTable.id, mc.conversationId), eq(conversationsTable.type, "direct")));
    if (conv) {
      const targetP = await db.select().from(conversationParticipantsTable)
        .where(and(eq(conversationParticipantsTable.conversationId, conv.id), eq(conversationParticipantsTable.userId, targetUserId)));
      if (targetP.length > 0) {
        res.json(conv);
        return;
      }
    }
  }

  const [conv] = await db.insert(conversationsTable).values({ type: "direct", createdById: userId }).returning();
  await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId });
  await db.insert(conversationParticipantsTable).values({ conversationId: conv.id, userId: targetUserId });
  res.status(201).json(conv);
});

router.post("/agent/conversations/:id/messages", requireAuth, requireAgentStaffPermission("messages"), async (req, res): Promise<void> => {
  if (!AGENT_ROLE_LIST.includes(req.user!.role)) { res.status(403).json({ error: "Agents only" }); return; }
  const userId = req.user!.id;
  const conversationId = parseInt(String(req.params.id), 10);
  if (isNaN(conversationId)) { res.status(400).json({ error: "Invalid conversation id" }); return; }
  const { content, metadata } = req.body;

  const hasAttachment = metadata?.attachment?.fileName;
  if ((!content || !content.trim()) && !hasAttachment) { res.status(400).json({ error: "Message content or attachment is required" }); return; }

  if (hasAttachment) {
    const att = metadata.attachment;
    if (!att.fileUrl || typeof att.fileUrl !== "string" || !att.fileUrl.startsWith("/api/storage/objects/")) {
      res.status(400).json({ error: "Invalid attachment URL" }); return;
    }
    if (typeof att.fileSize !== "number" || att.fileSize <= 0 || att.fileSize > 25 * 1024 * 1024) {
      res.status(400).json({ error: "Invalid attachment size" }); return;
    }
  }

  const participation = await db.select().from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(conversationParticipantsTable.userId, userId)));
  if (participation.length === 0) { res.status(403).json({ error: "Not a participant" }); return; }

  const messageContent = content?.trim() || (hasAttachment ? `📎 ${metadata.attachment.fileName}` : "");

  let message;
  try {
    message = await persistInternalMessage({
      conversationId, senderId: userId, content: messageContent, channel: "internal",
      metadata: metadata || {}, attachment: hasAttachment ? metadata.attachment : null,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code.startsWith("MESSAGE_ATTACHMENT_") || code === "MESSAGE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(code === "MESSAGE_ATTACHMENT_NOT_FOUND" ? 400 : 409).json({ error: "Attachment is missing, changed, or already used" });
      return;
    }
    throw error;
  }

  const otherParticipants = await db
    .select({ odUserId: conversationParticipantsTable.userId })
    .from(conversationParticipantsTable)
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), sql`${conversationParticipantsTable.userId} != ${userId}`));

  const senderUser = await db.select({ firstName: usersTable.firstName, lastName: usersTable.lastName }).from(usersTable).where(eq(usersTable.id, userId));
  const senderName = senderUser[0] ? `${senderUser[0].firstName} ${senderUser[0].lastName}` : "Agent";
  const agentRecipientUsers = otherParticipants.length > 0
    ? await db.select({ id: usersTable.id, role: usersTable.role })
        .from(usersTable)
        .where(inArray(usersTable.id, otherParticipants.map(p => p.odUserId)))
    : [];
  const agentRecipientRoles = new Map(agentRecipientUsers.map(recipient => [recipient.id, recipient.role]));
  const portalRecipients = {
    student: otherParticipants.filter(p => agentRecipientRoles.get(p.odUserId) === "student").map(p => p.odUserId),
    agent: otherParticipants.filter(p => AGENT_ROLE_LIST.includes(agentRecipientRoles.get(p.odUserId) || "")).map(p => p.odUserId),
    staff: otherParticipants.filter(p => {
      const role = agentRecipientRoles.get(p.odUserId) || "";
      return role !== "student" && !AGENT_ROLE_LIST.includes(role);
    }).map(p => p.odUserId),
  };
  const agentDispatchBase = {
    event: "message.new",
    title: `New message from ${senderName}`,
    body: messageContent.substring(0, 150),
    icon: "message-circle",
    actorUserId: userId,
    templateVars: { senderName },
    data: { conversationId, messageId: message.id },
  };
  if (portalRecipients.staff.length > 0) {
    await dispatchNotification({ ...agentDispatchBase, actionUrl: `/staff/messages?tab=internal&conversation=${conversationId}`, recipientUserIds: portalRecipients.staff });
  }
  if (portalRecipients.agent.length > 0) {
    await dispatchNotification({ ...agentDispatchBase, actionUrl: `/agent/messages?conversation=${conversationId}`, recipientUserIds: portalRecipients.agent });
  }
  if (portalRecipients.student.length > 0) {
    await dispatchNotification({ ...agentDispatchBase, actionUrl: `/student/messages?conversation=${conversationId}`, recipientUserIds: portalRecipients.student });
  }

  res.status(201).json(message);
  if (content?.trim()) {
    void maybeAutoReply({
      conversationId,
      inboundMessageId: message.id,
    }).catch((error) => {
      console.error(`[MESSAGES] agent internal AI reply failed for conversation #${conversationId}:`, error);
    });
  }
});

export default router;
