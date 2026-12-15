import { managedPopup, visiblePopup } from "../lib/popupScope";
import { callerOwnsObject } from "../lib/objectAuthz";
import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import { isDisplayUrl } from "../lib/displayUrl";
import { Router, type IRouter, type Request } from "express";
import { db, popupsTable, popupDismissalsTable, usersTable, agentsTable, agentBranchesTable, branchesTable } from "@workspace/db";
import { sql, eq, and, isNull, inArray, desc } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { ADMIN_ROLES, AGENT_ROLES } from "../lib/roles";

const router: IRouter = Router();

type PopupTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
function targetIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > 500 ||
      value.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647)) return null;
  return [...new Set<number>(value)];
}

async function lockRecipients(tx: PopupTx, req: Request, audience: string, ids: number[]) {
  const user = req.user!;
  if (audience !== "specific_agents") {
    if (user.role !== "super_admin") throw new WriteAuthorityChanged();
    return;
  }
  if (!ids.length || (user.role !== "super_admin" && !user.branchId)) throw new WriteAuthorityChanged();
  const recipients = await tx.select({ id: usersTable.id }).from(usersTable)
    .innerJoin(agentsTable, eq(agentsTable.userId, usersTable.id))
    .innerJoin(agentBranchesTable, eq(agentBranchesTable.agentId, agentsTable.id))
    .innerJoin(branchesTable, eq(branchesTable.id, agentBranchesTable.branchId))
    .where(and(inArray(usersTable.id, ids), inArray(usersTable.role, ["agent", "sub_agent"]),
      eq(usersTable.isActive, true), isNull(usersTable.deletedAt), isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"), isNull(branchesTable.archivedAt),
      user.role === "super_admin" ? undefined : eq(branchesTable.id, user.branchId!)))
    .orderBy(usersTable.id).for("share");
  if (new Set(recipients.map(row => row.id)).size !== ids.length) throw new WriteAuthorityChanged();
}

async function ownsPopupImage(req: Request, image: unknown) {
  const path = typeof image === "string" ? image.trim() : "";
  if (!path.startsWith("/api/storage/")) return true;
  return path.startsWith("/api/storage/objects/branding/popups/") &&
    await callerOwnsObject(req.user!.id, path);
}

router.get("/popups", crmAction("settings.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const rows = await db
    .select()
    .from(popupsTable)
    .where(managedPopup(req.user!))
    .orderBy(desc(popupsTable.createdAt));
  res.json({ data: rows });
});

router.get("/popups/active", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const user = req.user!;
  const isAgent = (AGENT_ROLES as readonly string[]).includes(user.role);
  if (!isAgent) {
    res.json({ data: [] });
    return;
  }

  const rows = await db.select().from(popupsTable).where(visiblePopup(user))
    .orderBy(desc(popupsTable.createdAt));

  const userDismissals = await db
    .select()
    .from(popupDismissalsTable)
    .where(eq(popupDismissalsTable.userId, user.id));

  const permanentDismissedIds = new Set(
    userDismissals.filter(d => d.permanent).map(d => d.popupId)
  );

  const anyDismissedIds = new Set(
    userDismissals.map(d => d.popupId)
  );

  const eligible = rows.filter(popup => {
    if (permanentDismissedIds.has(popup.id)) return false;

    if (popup.targetAudience === "specific_agents") {
      const ids = Array.isArray(popup.targetAgentIds) ? popup.targetAgentIds : [];
      if (!ids.includes(user.id)) return false;
    }

    if (popup.frequency === "once_per_user" && anyDismissedIds.has(popup.id)) return false;

    return true;
  });

  res.setHeader("Cache-Control", "private, no-store");
  res.json({ data: eligible.map(({ targetAgentIds, createdBy, ...popup }) => popup) });
});

router.get("/popups/:id", crmAction("settings.view"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = /^[1-9]\d{0,9}$/.test(String(req.params.id)) && Number(req.params.id) <= 2147483647 ? Number(req.params.id) : NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [row] = await db.select().from(popupsTable).where(and(eq(popupsTable.id, id), managedPopup(req.user!)));
  if (!row) { res.status(404).json({ error: "Popup not found" }); return; }
  res.json(row);
});

router.post("/popups", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const {
    title, content, imageUrl, linkUrl, linkText,
    targetAudience, targetAgentIds, frequency, status,
    startsAt, expiresAt,
  } = req.body || {};
  if ([imageUrl, linkUrl].some(v => v != null && (typeof v !== "string" || (v.trim() && !isDisplayUrl(v.trim()))))) {
    res.status(400).json({ error: "Invalid URL" }); return;
  }

  if (typeof title !== "string" || !title.trim()) {
    res.status(400).json({ error: "Title is required" }); return;
  }
  if (typeof content !== "string" || !content.trim()) {
    res.status(400).json({ error: "Content is required" }); return;
  }

  const validAudiences = ["all_users", "all_agents", "specific_agents"];
  const aud = typeof targetAudience === "string" ? targetAudience : "all_agents";
  if (!validAudiences.includes(aud)) {
    res.status(400).json({ error: "Invalid target audience" }); return;
  }

  const validFreqs = ["every_session", "every_login", "once_per_user"];
  const freq = typeof frequency === "string" ? frequency : "every_session";
  if (!validFreqs.includes(freq)) {
    res.status(400).json({ error: "Invalid frequency" }); return;
  }

  const validStatuses = ["active", "inactive"];
  const stat = typeof status === "string" ? status : "active";
  if (!validStatuses.includes(stat)) {
    res.status(400).json({ error: "Invalid status" }); return;
  }

  const agentIds = aud === "specific_agents" ? targetIds(targetAgentIds) : [];
  if (!agentIds || (aud === "specific_agents" && !agentIds.length)) {
    res.status(400).json({ error: "Invalid recipients" }); return;
  }
  if (!await ownsPopupImage(req, imageUrl)) { res.status(403).json({error:"Invalid image owner"}); return; }

  const [created] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["settings.edit"]);
    await lockRecipients(tx, req, aud, agentIds);
    return tx
      .insert(popupsTable)
      .values({
        title: title.trim(),
        content: content.trim(),
        imageUrl: typeof imageUrl === "string" && imageUrl.trim() ? imageUrl.trim() : null,
        linkUrl: typeof linkUrl === "string" && linkUrl.trim() ? linkUrl.trim() : null,
        linkText: typeof linkText === "string" && linkText.trim() ? linkText.trim() : null,
        targetAudience: aud,
        targetAgentIds: agentIds,
        frequency: freq,
        status: stat,
        startsAt: startsAt ? new Date(startsAt) : null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        createdBy: req.user!.id,
      })
      .returning()
  });

  res.status(201).json(created);
});

router.put("/popups/:id", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = /^[1-9]\d{0,9}$/.test(String(req.params.id)) && Number(req.params.id) <= 2147483647 ? Number(req.params.id) : NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [existing] = await db.select().from(popupsTable).where(and(eq(popupsTable.id, id), managedPopup(req.user!)));
  if (!existing) { res.status(404).json({ error: "Popup not found" }); return; }

  const {
    title, content, imageUrl, linkUrl, linkText,
    targetAudience, targetAgentIds, frequency, status,
    startsAt, expiresAt,
  } = req.body || {};
  if ([imageUrl, linkUrl].some(v => v != null && (typeof v !== "string" || (v.trim() && !isDisplayUrl(v.trim()))))) {
    res.status(400).json({ error: "Invalid URL" }); return;
  }

  const updates: Partial<typeof popupsTable.$inferInsert> = {};

  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "Title is required" }); return;
    }
    updates.title = title.trim();
  }
  if (content !== undefined) {
    if (typeof content !== "string" || !content.trim()) {
      res.status(400).json({ error: "Content is required" }); return;
    }
    updates.content = content.trim();
  }
  if (imageUrl !== undefined) updates.imageUrl = typeof imageUrl === "string" && imageUrl.trim() ? imageUrl.trim() : null;
  if (linkUrl !== undefined) updates.linkUrl = typeof linkUrl === "string" && linkUrl.trim() ? linkUrl.trim() : null;
  if (linkText !== undefined) updates.linkText = typeof linkText === "string" && linkText.trim() ? linkText.trim() : null;

  if (targetAudience !== undefined) {
    const validAudiences = ["all_users", "all_agents", "specific_agents"];
    if (!validAudiences.includes(targetAudience)) {
      res.status(400).json({ error: "Invalid target audience" }); return;
    }
    updates.targetAudience = targetAudience;
  }

  if (targetAgentIds !== undefined) {
    const ids = targetIds(targetAgentIds);
    if (!ids) { res.status(400).json({error:"Invalid recipients"}); return; }
    updates.targetAgentIds = ids;
  }

  if (frequency !== undefined) {
    const validFreqs = ["every_session", "every_login", "once_per_user"];
    if (!validFreqs.includes(frequency)) {
      res.status(400).json({ error: "Invalid frequency" }); return;
    }
    updates.frequency = frequency;
  }

  if (status !== undefined) {
    const validStatuses = ["active", "inactive"];
    if (!validStatuses.includes(status)) {
      res.status(400).json({ error: "Invalid status" }); return;
    }
    updates.status = status;
  }

  if (startsAt !== undefined) updates.startsAt = startsAt ? new Date(startsAt) : null;
  if (expiresAt !== undefined) updates.expiresAt = expiresAt ? new Date(expiresAt) : null;

  if (updates.imageUrl && updates.imageUrl !== existing.imageUrl && !await ownsPopupImage(req, updates.imageUrl)) {
    res.status(403).json({error:"Invalid image owner"}); return;
  }
  const [updated] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["settings.edit"]);
    const [current] = await tx.select().from(popupsTable).where(and(eq(popupsTable.id, id),
      managedPopup(req.user!))).for("update");
    if (!current || current.updatedAt.getTime() !== existing.updatedAt.getTime()) throw new WriteAuthorityChanged();
    const audience = updates.targetAudience ?? current.targetAudience;
    if (audience !== "specific_agents") updates.targetAgentIds = [];
    await lockRecipients(tx, req, audience, updates.targetAgentIds ?? current.targetAgentIds);
    return tx
      .update(popupsTable)
      .set(updates)
      .where(eq(popupsTable.id, id))
      .returning()
  });

  res.json(updated);
});

router.delete("/popups/:id", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = /^[1-9]\d{0,9}$/.test(String(req.params.id)) && Number(req.params.id) <= 2147483647 ? Number(req.params.id) : NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [deleted] = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["settings.edit"]);
    return tx
      .delete(popupsTable)
      .where(and(eq(popupsTable.id, id), managedPopup(req.user!)))
      .returning()
  });
  if (!deleted) { res.status(404).json({ error: "Popup not found" }); return; }
  res.json({ ok: true });
});

router.post("/popups/:id/dismiss", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const id = /^[1-9]\d{0,9}$/.test(String(req.params.id)) && Number(req.params.id) <= 2147483647 ? Number(req.params.id) : NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const user = req.user!;
  const permanent = req.body?.permanent === true;

  const dismissed = await db.transaction(async tx => {
    await lockWriteActor(tx, req, []);
    if (!(AGENT_ROLES as readonly string[]).includes(user.role)) return false;
    const [popup] = await tx.select().from(popupsTable).where(and(
      eq(popupsTable.id, id), visiblePopup(user),
    )).for("share");
    if (!popup) return false;
    await tx.execute(sql`select pg_advisory_xact_lock(${user.id}::int, ${id}::int)`);
    const [existing] = await tx
      .select({ id: popupDismissalsTable.id, permanent: popupDismissalsTable.permanent })
      .from(popupDismissalsTable)
      .where(
        and(
          eq(popupDismissalsTable.popupId, id),
          eq(popupDismissalsTable.userId, user.id)
        )
      );

    if (existing) {
      if (permanent && !existing.permanent) {
        await tx
          .update(popupDismissalsTable)
          .set({ permanent: true })
          .where(eq(popupDismissalsTable.id, existing.id));
      }
    } else {
      await tx.insert(popupDismissalsTable).values({
        popupId: id,
        userId: user.id,
        permanent,
      });
    }
    return true;
  });
  if (!dismissed) { res.status(404).json({ error: "Popup not found" }); return; }
  res.json({ ok: true });
});


export default router;
