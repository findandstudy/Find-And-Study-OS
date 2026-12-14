import { intakeBranch } from "../branchAssignment";
import { getCurrentSeason } from "../season";
import {
  db,
  conversationsTable,
  messagesTable,
  externalContactsTable,
  channelAccountsTable,
  agentsTable,
  leadsTable,
} from "@workspace/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { lockIdentityKeys, resolveIdentity, verifiedOwner, type SignedSender } from "./identityResolver";
import { toE164 } from "./phone";
import { dispatchNotification } from "../notificationDispatcher";
import { inboxBus } from "./eventBus";
import { applyLeadAssignmentRules } from "../leadAssignment";
import { getAiAgentConfig } from "./aiAgentConfig";
import { resolveInboundCommunicationContext } from "./channelAccountConfig";
import { resolveWorkSource, captureWorkSource } from "../workPipelines";

export interface InboundContactInfo {
  externalId: string;
  displayName?: string | null;
  phone?: string | null;
  email?: string | null;
  metadata?: Record<string, unknown>;
}

export interface InboundMessageInfo {
  externalMessageId: string;
  text: string;
  externalThreadId?: string | null;
  receivedAt?: Date;
  metadata?: Record<string, unknown>;
}

export interface InboundResult {
  conversationId: number;
  messageId: number;
  externalContactId: number;
  duplicate: boolean;
  unmatched: boolean;
}

/**
 * Idempotent inbound message ingestion. Handles:
 *   - upsert external_contacts by (channel, externalId)
 *   - identity resolution (strong / ambiguous / none)
 *   - upsert conversation by (channelAccountId, externalThreadId)
 *   - dedupe message by (channel, externalMessageId)
 *   - notification dispatch on new inbound
 */
export async function processInboundMessage(opts: {
  channel: string;
  channelAccountId?: number | null;
  verifiedSender?: SignedSender;
  contact: InboundContactInfo;
  message: InboundMessageInfo;
}): Promise<InboundResult> {
  const { channel, channelAccountId = null, contact, message } = opts;
  const proof = opts.verifiedSender;
  const sender = proof && channel === "whatsapp" && channelAccountId === proof.accountId &&
    proof.externalId === contact.externalId && proof.phoneE164 === "+" + String(contact.phone || "").replace(/^\+/, "")
    ? proof : undefined;
  const phoneE164 = sender?.phoneE164 ?? toE164(contact.phone || null);
  const workBoardId = channelAccountId ? await resolveWorkSource("channel",String(channelAccountId)) : null;
  const inboundCommunicationContext = channelAccountId
    ? await resolveInboundCommunicationContext(channelAccountId)
    : null;

  // Race-safe upsert: insert with onConflictDoNothing on the (channel, externalId)
  // unique index. If the row already exists OR was inserted concurrently by
  // another worker, refetch it. This eliminates select-then-insert TOCTOU.
  const [insertedContact] = await db
    .insert(externalContactsTable)
    .values({
      channel,
      externalId: contact.externalId,
      displayName: contact.displayName || null,
      phone: contact.phone || null,
      phoneE164,
      email: contact.email ? String(contact.email).toLowerCase() : null,
      metadata: contact.metadata || {},
    })
    .onConflictDoNothing({
      target: [externalContactsTable.channel, externalContactsTable.externalId],
    })
    .returning();

  let externalContact = insertedContact;
  if (!externalContact) {
    const [refetched] = await db
      .select()
      .from(externalContactsTable)
      .where(
        and(
          eq(externalContactsTable.channel, channel),
          eq(externalContactsTable.externalId, contact.externalId),
        ),
      );
    externalContact = refetched;
    if (!externalContact) {
      throw new Error("processInbound: external contact upsert returned no row");
    }
  }
  // Refresh metadata on the canonical row when not freshly inserted.
  if (insertedContact === undefined) {
    const [refreshed] = await db
      .update(externalContactsTable)
      .set({
        lastSeenAt: new Date(),
        displayName: externalContact.displayName || contact.displayName || null,
        phone: externalContact.phone || contact.phone || null,
        phoneE164: externalContact.phoneE164 || phoneE164,
        email: externalContact.email || (contact.email ? String(contact.email).toLowerCase() : null),
      })
      .where(eq(externalContactsTable.id, externalContact.id)).returning();
    if (!refreshed) throw new Error("Inbound contact no longer exists");
    externalContact = refreshed;
  }

  let identityAmbiguous = false;
  if (!workBoardId && !externalContact.isBlocked && !externalContact.leadId && !externalContact.studentId && !externalContact.agentId) {
    const decision = await db.transaction(async tx => {
      await lockIdentityKeys(tx, [
        phoneE164 ? "phone:" + phoneE164 : null,
        contact.email ? "email:" + contact.email.trim().toLowerCase() : null,
        externalContact.email ? "email:" + externalContact.email.trim().toLowerCase() : null,
      ]);
      const [live] = await tx.select().from(externalContactsTable)
        .where(eq(externalContactsTable.id, externalContact.id)).for("update");
      if (!live || live.channel !== channel || live.externalId !== contact.externalId)
        throw new Error("Inbound contact changed");
      if (live.isBlocked || live.leadId || live.studentId || live.agentId) return { live, hold: false };
      if (live.phoneE164 && phoneE164 && live.phoneE164 !== phoneE164) return { live, hold: true };
      const resolution = await resolveIdentity({
        phone: phoneE164 || live.phoneE164, email: contact.email || live.email, alternateEmail: live.email,
      }, tx);
      if (resolution.outcome === "none") return { live, hold: false };
      const candidate = resolution.candidates[0];
      if (resolution.outcome !== "strong" || !sender || live.phoneE164 !== sender.phoneE164 ||
          !(await verifiedOwner(tx, sender, candidate))) return { live, hold: true };

      // A contact can be shared by several threads. Do not silently bind a
      // second receiving account or override a staff review already in progress.
      const [review] = await tx.select({ id: conversationsTable.id }).from(conversationsTable)
        .where(and(eq(conversationsTable.externalContactId, live.id),
          sql`(${conversationsTable.channelAccountId} is distinct from ${sender.accountId}
             or ${conversationsTable.needsHuman} = true)`)).limit(1);
      if (review) return { live, hold: true };
      const [linked] = await tx.update(externalContactsTable).set({
        leadId: candidate.type === "lead" ? candidate.id : null,
        studentId: candidate.type === "student" ? candidate.id : null,
        agentId: candidate.type === "agent" ? candidate.id : null,
      }).where(eq(externalContactsTable.id, live.id)).returning();
      return { live: linked, hold: false };
    });
    externalContact = decision.live;
    identityAmbiguous = decision.hold;
  }

  // agent_ref pipeline (web_form sub-agent referrals): if no identity match yet
  // and an agent_ref was provided, try to match it to an agent via agencyCode and
  // auto-create a lead with assignedAgentId set. Conversation ownership stays null.
  // Spec: lib/db/schema/leads.ts assignedAgentId path; conversation.assignedToId untouched.
  let subAgentMatch: { agentId: number; agencyCode: string | null; displayName: string } | null = null;
  const readAgentRef = (m: Record<string, unknown> | undefined): unknown => {
    if (!m || typeof m !== "object") return null;
    return (m as { agentRef?: unknown }).agentRef ?? null;
  };
  const agentRefRaw = readAgentRef(contact.metadata) || readAgentRef(message.metadata);
  const agentRef = agentRefRaw ? String(agentRefRaw).trim() : "";
  if (!workBoardId && !identityAmbiguous && !externalContact.isBlocked && agentRef && !externalContact.leadId && !externalContact.studentId && !externalContact.agentId) {
    try {
      const matches = await db
        .select({ id: agentsTable.id, code: agentsTable.agencyCode, name: agentsTable.companyName })
        .from(agentsTable)
        .where(sql`lower(${agentsTable.agencyCode}) = lower(${agentRef}) OR lower(${agentsTable.legacyAgencyCode}) = lower(${agentRef})`)
        .limit(2);
      if (matches.length > 1) identityAmbiguous = true;
      if (matches.length === 1) {
        const [matched] = matches;
        // Split displayName into first/last; fall back to channel handle.
        const fullName = (contact.displayName || "").trim();
        const parts = fullName.split(/\s+/).filter(Boolean);
        const firstName = parts[0] || (contact.email?.split("@")[0]) || (contact.phone || "Web");
        const lastName = parts.slice(1).join(" ") || "Lead";
        const createdLead = await db.transaction(async tx => {
          await lockIdentityKeys(tx, [phoneE164 ? "phone:" + phoneE164 : null,
            externalContact.email ? "email:" + externalContact.email.trim().toLowerCase() : null]);
          const [live] = await tx.select().from(externalContactsTable)
            .where(eq(externalContactsTable.id, externalContact.id)).for("update");
          if (!live || live.isBlocked || live.leadId || live.studentId || live.agentId) return null;
          const check = await resolveIdentity({ phone: live.phoneE164, email: live.email }, tx);
          if (check.outcome !== "none") return null;
          const [created] = await tx.insert(leadsTable)
            .values({
              branchId: await intakeBranch(tx, matched.id),
              season: await getCurrentSeason(tx),
              firstName,
              lastName,
              email: contact.email ? String(contact.email).toLowerCase() : null,
              phone: contact.phone || null,
              phoneE164,
              source: `web_form:${agentRef}`,
              status: "new",
              agentId: matched.id,
              originType: "agent",
              originEntityType: "agent",
              originEntityId: matched.id,
              originDisplayName: matched.name || matched.code || `Agent #${matched.id}`,
            })
            .returning({ id: leadsTable.id });
          await tx.update(externalContactsTable).set({ leadId: created.id }).where(eq(externalContactsTable.id, live.id));
          return created;
        });
        if (!createdLead) identityAmbiguous = true;
        if (createdLead) {
          await applyLeadAssignmentRules({
            id: createdLead.id,
            agentId: matched.id,
            source: `web_form:${agentRef}`,
            phone: contact.phone || null,
            country: null,
            interestedCountry: null,
          });
          externalContact = { ...externalContact, leadId: createdLead.id };
          subAgentMatch = {
            agentId: matched.id,
            agencyCode: matched.code,
            displayName: matched.name || matched.code || `Agent #${matched.id}`,
          };
        }
      }
    } catch {
      identityAmbiguous = true;
      console.warn("[INBOX] Referral requires review");
    }
  }

  // Do not use a placeholder to bypass an ambiguous identity resolution.
  if (!workBoardId && !identityAmbiguous && !externalContact.isBlocked && sender && channel === "whatsapp" &&
      channelAccountId != null && phoneE164 && !contact.externalId.startsWith("wa_out:")) {
    try {
      await reconcileOutboundThread({
        accountId: channelAccountId, contactId: externalContact.id, phoneE164,
        externalId: contact.externalId, threadId: message.externalThreadId || contact.externalId,
      });
    } catch {
      // A concurrent webhook can claim the thread first. All changes roll
      // back and the canonical upsert below checks the winning contact.
      console.warn("[INBOX] Outbound reconciliation skipped");
    }
  }

  const isLinked = Boolean(externalContact.leadId || externalContact.studentId || externalContact.agentId);
  const isBlocked = externalContact.isBlocked === true;

  const externalThreadId = message.externalThreadId || contact.externalId;

  // Conversation identity is keyed by (channel, channelAccountId, externalThreadId)
  // so multiple WA business accounts (or web-form forms) cannot collide on the
  // same externalThreadId. When channelAccountId is null (legacy / unknown),
  // we fall back to channel + thread to preserve idempotency.
  const convIdentityWhere = channelAccountId == null
    ? and(
        eq(conversationsTable.channel, channel),
        isNull(conversationsTable.channelAccountId),
        eq(conversationsTable.externalThreadId, externalThreadId),
      )
    : and(
        eq(conversationsTable.channel, channel),
        eq(conversationsTable.channelAccountId, channelAccountId),
        eq(conversationsTable.externalThreadId, externalThreadId),
      );
  // Race-safe conversation upsert. The unique index is
  // (channel_account_id, external_thread_id) — when channelAccountId is null
  // we can't rely on the partial unique constraint catching duplicates, so
  // fall back to select-then-insert (acceptable: null channelAccountId only
  // occurs in legacy/unconfigured paths with low concurrency).
  let conversation = (
    await db
      .select()
      .from(conversationsTable)
      .where(convIdentityWhere)
      .limit(1)
  )[0];

  if (!conversation) {
    // New conversations start with the bot toggle from the "default-on for new
    // chats" setting (default OFF — nothing auto-enables until staff opt in).
    const aiConfig = await getAiAgentConfig(inboundCommunicationContext?.aiBotId);
    const insertResult = await db
      .insert(conversationsTable)
      .values({
        type: "external",
        title: contact.displayName || contact.phone || channel,
        channel,
        channelAccountId,
        aiBotId: inboundCommunicationContext?.aiBotId ?? null,
        communicationPipelineId: inboundCommunicationContext?.communicationPipelineId ?? null,
        externalContactId: externalContact.id,
        externalThreadId,
        unmatched: !isLinked,
        status: "open",
        botEnabled: isBlocked || workBoardId || identityAmbiguous ? false : aiConfig.defaultOnForNew,
        needsHuman: identityAmbiguous,
        lastMessageAt: message.receivedAt || new Date(),
        lastMessagePreview: message.text.slice(0, 200),
        lastInboundAt: message.receivedAt || new Date(),
        metadata: subAgentMatch
          ? { source: channel, subAgent: subAgentMatch }
          : { source: channel },
      })
      .onConflictDoNothing({
        target: [conversationsTable.channelAccountId, conversationsTable.externalThreadId],
      })
      .returning();
    if (insertResult.length > 0) {
      conversation = insertResult[0];
    } else {
      // Concurrent insert won the race — refetch the canonical conversation row.
      const [refetched] = await db
        .select()
        .from(conversationsTable)
        .where(convIdentityWhere)
        .limit(1);
      conversation = refetched;
      if (!conversation) {
        throw new Error("processInbound: conversation upsert returned no row");
      }
    }
  }

  if (conversation.externalContactId !== externalContact.id) {
    throw new Error("Inbound thread contact does not match");
  }
  if (identityAmbiguous && (!conversation.needsHuman || conversation.botEnabled || !conversation.unmatched)) {
    await db.update(conversationsTable).set({ unmatched: true, botEnabled: false, needsHuman: true })
      .where(and(eq(conversationsTable.id, conversation.id),
        eq(conversationsTable.externalContactId, externalContact.id)));
  }

  // Attach legacy conversations to their inbound pipeline once it becomes
  // known, but never move a conversation that was already pinned elsewhere.
  if (
    inboundCommunicationContext &&
    (!conversation.aiBotId || !conversation.communicationPipelineId)
  ) {
    const communicationPatch = {
      ...(conversation.aiBotId
        ? {}
        : { aiBotId: inboundCommunicationContext.aiBotId }),
      ...(conversation.communicationPipelineId
        ? {}
        : {
            communicationPipelineId:
              inboundCommunicationContext.communicationPipelineId,
          }),
    };
    await db
      .update(conversationsTable)
      .set(communicationPatch)
      .where(eq(conversationsTable.id, conversation.id));
    conversation = { ...conversation, ...communicationPatch };
  }

  // A blocked contact may still submit a webhook at the provider, but the
  // CRM must treat the block as a real communication boundary: do not persist
  // the inbound content, notify staff, publish a live event, or invoke AI.
  // Re-read the contact immediately before the insert to close the race where
  // staff block a contact while a provider webhook is being processed.
  const [blockState] = await db
    .select({ isBlocked: externalContactsTable.isBlocked })
    .from(externalContactsTable)
    .where(eq(externalContactsTable.id, externalContact.id))
    .limit(1);
  if (!blockState || blockState.isBlocked === true) {
    await db
      .update(conversationsTable)
      .set({ botEnabled: false, botReplyCount: 0 })
      .where(eq(conversationsTable.id, conversation.id));
    if (channelAccountId) {
      await db
        .update(channelAccountsTable)
        .set({ lastSeenAt: new Date() })
        .where(eq(channelAccountsTable.id, channelAccountId));
    }
    return {
      conversationId: conversation.id,
      // No message row is created for blocked contacts; 0 is an explicit
      // ignored/tombstone-free result for webhook callers.
      messageId: 0,
      externalContactId: externalContact.id,
      duplicate: false,
      unmatched: !isLinked,
    };
  }

  if (workBoardId && channelAccountId) {
    // Preserve inbox delivery while keeping this business process out of the
    // student lead capture/AI automation corridor. Retried messages repair a
    // missing card through the same idempotent source identity.
    await db.update(conversationsTable).set({botEnabled:false}).where(eq(conversationsTable.id,conversation.id));
    await captureWorkSource({kind:"channel",key:String(channelAccountId),identity:String(conversation.id),title:contact.displayName||contact.email||contact.phone||channel,description:message.text,contactName:contact.displayName||"",email:contact.email||"",phone:contact.phone||"",conversationId:conversation.id});
  }

  // Race-safe message insert. The unique index on (channel, externalMessageId)
  // doubles as our dedupe guarantee — a duplicate webhook delivery is dropped
  // by the DB and we report `duplicate: true` after a refetch.
  const insertedRows = await db
    .insert(messagesTable)
    .values({
      conversationId: conversation.id,
      content: message.text,
      channel,
      direction: "inbound",
      status: "received",
      externalMessageId: message.externalMessageId,
      sentAt: message.receivedAt || new Date(),
      metadata: message.metadata || {},
    })
    .onConflictDoNothing({
      target: [messagesTable.channel, messagesTable.externalMessageId],
    })
    .returning();

  if (insertedRows.length === 0) {
    const [existingMsg] = await db
      .select({ id: messagesTable.id })
      .from(messagesTable)
      .where(
        and(
          eq(messagesTable.channel, channel),
          eq(messagesTable.externalMessageId, message.externalMessageId),
        ),
      );
    return {
      conversationId: conversation.id,
      messageId: existingMsg?.id ?? 0,
      externalContactId: externalContact.id,
      duplicate: true,
      unmatched: !isLinked,
    };
  }
  const inserted = insertedRows[0];

  // Re-check after the insert as well. If a block was committed while the
  // provider request was in flight, remove the just-created row before any
  // conversation update, notification, live event, or AI work can observe it.
  const [postInsertBlockState] = await db
    .select({ isBlocked: externalContactsTable.isBlocked })
    .from(externalContactsTable)
    .where(eq(externalContactsTable.id, externalContact.id))
    .limit(1);
  if (postInsertBlockState?.isBlocked === true) {
    await db.delete(messagesTable).where(eq(messagesTable.id, inserted.id));
    await db
      .update(conversationsTable)
      .set({ botEnabled: false, botReplyCount: 0 })
      .where(eq(conversationsTable.id, conversation.id));
    if (channelAccountId) {
      await db
        .update(channelAccountsTable)
        .set({ lastSeenAt: new Date() })
        .where(eq(channelAccountsTable.id, channelAccountId));
    }
    return {
      conversationId: conversation.id,
      messageId: 0,
      externalContactId: externalContact.id,
      duplicate: false,
      unmatched: !isLinked,
    };
  }

  await db
    .update(conversationsTable)
    .set({
      lastMessageAt: message.receivedAt || new Date(),
      lastMessagePreview: message.text.slice(0, 200),
      lastInboundAt: message.receivedAt || new Date(),
      // `botReplyCount` is a consecutive AI-output guard, not a lifetime
      // conversation counter. Every accepted human inbound breaks the AI
      // streak, including messages on a reused provider thread.
      botReplyCount: 0,
      ...(isBlocked ? { botEnabled: false } : { status: "open" }),
      unmatched: !isLinked,
    })
    .where(eq(conversationsTable.id, conversation.id));

  if (channelAccountId) {
    await db
      .update(channelAccountsTable)
      .set({ lastSeenAt: new Date() })
      .where(eq(channelAccountsTable.id, channelAccountId));
  }

  if (!isBlocked) try {
    // Targeting:
    //   - if conversation has an assignee, send only to that user (assigned semantics).
    //   - else fall through to role-based routing in dispatchNotification.
    const recipientUserIds = conversation.assignedToId ? [conversation.assignedToId] : undefined;
    const baseData = {
      conversationId: conversation.id,
      channel,
      unmatched: !isLinked,
      assignedToId: conversation.assignedToId || null,
    };

    // Always dispatch inbox.new_message on every new inbound (per spec).
    // dispatchNotification writes in_app DB records synchronously then fires
    // email/WA delivery in the background — so await here is safe and fast.
    await dispatchNotification({
      event: "inbox.new_message",
      title: `New ${channel} message from ${contact.displayName || contact.phone || "contact"}`,
      body: message.text.slice(0, 280),
      actionUrl: `/staff/messages?conversation=${conversation.id}`,
      icon: "message",
      recipientUserIds,
      data: baseData,
    });

    // Additionally dispatch inbox.message_unmatched when no identity was
    // resolved, so the matching queue can route it to the appropriate role
    // pool. Channels (in_app / email / whatsapp) come from the UI-managed
    // notification rule — email is OFF by default to prevent mail floods.
    if (!isLinked && !workBoardId) {
      await dispatchNotification({
        event: "inbox.message_unmatched",
        title: `Unmatched ${channel} message — needs review`,
        body: message.text.slice(0, 280),
        actionUrl: `/staff/messages?conversation=${conversation.id}`,
        icon: "alert",
        // Unmatched fans out per its rule (no recipientUserIds override).
        data: baseData,
      });
    }
  } catch (err) {
    console.error("[INBOX] Notification dispatch failed:", err);
  }

  // Push live update to any connected staff inbox streams.
  try {
    inboxBus.publish({
      type: "message",
      conversationId: conversation.id,
      channel,
      assignedToId: conversation.assignedToId ?? null,
      unmatched: !isLinked,
      direction: "inbound",
    });
  } catch (err) {
    console.error("[INBOX] Live event publish failed:", err);
  }

  return {
    conversationId: conversation.id,
    messageId: inserted.id,
    externalContactId: externalContact.id,
    duplicate: false,
    unmatched: !isLinked,
  };
}

/**
 * Match only an unclaimed CRM thread on this receiving account. A phone
 * match alone never transfers a CRM link or another account's history.
 * Preserve the placeholder for other accounts and future reconciliation.
 */
export async function reconcileOutboundThread(input: {
  accountId: number; contactId: number; phoneE164: string; externalId: string; threadId: string;
}): Promise<boolean> {
  if (!input.threadId || !input.accountId || !input.phoneE164 || input.externalId.startsWith("wa_out:")) return false;
  const placeholder = "wa_out:" + input.phoneE164.replace(/^\+/, "");
  return db.transaction(async tx => {
    const [source] = await tx.select().from(externalContactsTable).where(and(
      eq(externalContactsTable.channel, "whatsapp"), eq(externalContactsTable.externalId, placeholder),
    ));
    if (!source || source.id === input.contactId) return false;
    const pending = await tx.select({ id: conversationsTable.id }).from(conversationsTable).where(and(
      eq(conversationsTable.channel, "whatsapp"), eq(conversationsTable.channelAccountId, input.accountId),
      eq(conversationsTable.externalContactId, source.id), isNull(conversationsTable.externalThreadId),
      eq(conversationsTable.isArchived, false), eq(conversationsTable.status, "open"),
    )).orderBy(conversationsTable.id).limit(2).for("update");
    if (pending.length !== 1) return false;

    const contacts = await tx.select().from(externalContactsTable)
      .where(inArray(externalContactsTable.id, [source.id, input.contactId]))
      .orderBy(externalContactsTable.id).for("update");
    const from = contacts.find(c => c.id === source.id);
    const to = contacts.find(c => c.id === input.contactId);
    if (!from || !to || from.externalId !== placeholder || to.externalId !== input.externalId ||
        contacts.some(c => c.isBlocked || c.channel !== "whatsapp" || c.phoneE164 !== input.phoneE164) ||
        from.agentId != null || to.agentId != null ||
        (from.leadId == null) === (from.studentId == null) ||
        from.studentId !== to.studentId || from.leadId !== to.leadId) return false;

    const [existing] = await tx.select({ id: conversationsTable.id }).from(conversationsTable).where(and(
      eq(conversationsTable.channelAccountId, input.accountId), eq(conversationsTable.externalThreadId, input.threadId),
    )).limit(1);
    if (existing) return false;
    const [moved] = await tx.update(conversationsTable)
      .set({ externalContactId: to.id, externalThreadId: input.threadId })
      .where(and(eq(conversationsTable.id, pending[0].id), eq(conversationsTable.externalContactId, source.id),
        eq(conversationsTable.channelAccountId, input.accountId), isNull(conversationsTable.externalThreadId)))
      .returning({ id: conversationsTable.id });
    return !!moved;
  });
}
