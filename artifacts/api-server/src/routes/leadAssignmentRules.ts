import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request } from "express";
import { db, leadAssignmentRulesTable, auditLogsTable } from "@workspace/db";
import { eq, asc } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { MANAGER_ROLES } from "../lib/roles";
import { assignmentPreviewHash, mapLegacyAssignment, parseAssignmentCriteria } from "../lib/leadAssignmentCriteria";

const router: IRouter = Router();

const VALID_STRATEGIES = ["first", "round_robin"] as const;

function sanitizeStringArray(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(x => String(x).trim()).filter(Boolean).slice(0, 200);
}
function sanitizeIntArray(v: any): number[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.map(Number).filter(n => Number.isSafeInteger(n) && n > 0))].slice(0, 200);
}

async function writeRuleAudit(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  req: Request,
  action: string,
  resourceId: number,
  changes: Record<string, unknown>,
): Promise<void> {
  await tx.insert(auditLogsTable).values({
    userId: req.user!.id,
    action,
    resource: "lead_assignment_rule",
    resourceId,
    changes: JSON.stringify(changes),
    ipAddress: req.ip || null,
  });
}

router.get("/settings/lead-assignment-rules", crmAction("settings.view"), requireAuth, requireRole(...MANAGER_ROLES), async (_req, res): Promise<void> => {
  const rows = await db.select().from(leadAssignmentRulesTable)
    .orderBy(asc(leadAssignmentRulesTable.priority), asc(leadAssignmentRulesTable.id));
  res.json({ data: rows });
});

router.post("/settings/lead-assignment-rules", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { name, priority, isActive, countries, universityIds, cities, phoneCodes, sources, staffUserIds, strategy } = req.body;
  if (!name || !String(name).trim()) { res.status(400).json({ error: "name is required" }); return; }
  const staff = sanitizeIntArray(staffUserIds);
  if (staff.length === 0) { res.status(400).json({ error: "At least one staff member is required" }); return; }
  const strat: "first" | "round_robin" = VALID_STRATEGIES.includes(strategy as any) ? strategy : "first";
  let criteria;
  try { criteria = req.body.criteria == null ? null : parseAssignmentCriteria(req.body.criteria); }
  catch { res.status(400).json({ error: "INVALID_ASSIGNMENT_CRITERIA" }); return; }

  const rule = await db.transaction(async tx => {
    const [created] = await tx.insert(leadAssignmentRulesTable).values({
      name: String(name).trim().slice(0, 200),
      priority: Number.isFinite(Number(priority)) ? Number(priority) : 0,
      isActive: isActive !== false,
      countries: sanitizeStringArray(countries),
      universityIds: sanitizeIntArray(universityIds),
      cities: sanitizeStringArray(cities),
      criteria,
      phoneCodes: sanitizeStringArray(phoneCodes),
      sources: sanitizeStringArray(sources),
      staffUserIds: staff,
      strategy: strat,
      lastAssignedIndex: 0,
    }).returning();
    await writeRuleAudit(tx, req, "create_lead_assignment_rule", created.id, { name: created.name });
    return created;
  });
  res.status(201).json(rule);
});

router.post("/settings/lead-assignment-rules/:id/conversion-preview", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "INVALID_ASSIGNMENT_RULE" }); return; }
  const [rule] = await db.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id, id));
  if (!rule) { res.status(404).json({ error: "ASSIGNMENT_RULE_NOT_FOUND" }); return; }
  try {
    const criteria = mapLegacyAssignment(rule, req.body.mapping);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ criteria, previewHash: assignmentPreviewHash(rule, criteria), legacyPreserved: true });
  } catch { res.status(400).json({ error: "INVALID_ASSIGNMENT_MAPPING" }); }
});

router.post("/settings/lead-assignment-rules/:id/convert", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) { res.status(400).json({ error: "INVALID_ASSIGNMENT_RULE" }); return; }
  const result = await db.transaction(async tx => {
    const [rule] = await tx.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id, id)).for("update");
    if (!rule) return { status: 404, error: "ASSIGNMENT_RULE_NOT_FOUND" };
    let criteria;
    try { criteria = mapLegacyAssignment(rule, req.body.mapping); }
    catch { return { status: 400, error: "INVALID_ASSIGNMENT_MAPPING" }; }
    if (req.body.previewHash !== assignmentPreviewHash(rule, criteria)) return { status: 409, error: "ASSIGNMENT_PREVIEW_STALE" };
    const [saved] = await tx.update(leadAssignmentRulesTable).set({ criteria }).where(eq(leadAssignmentRulesTable.id, id)).returning();
    await writeRuleAudit(tx, req, "convert_lead_assignment_rule", id, { fromVersion: 1, toVersion: 2, fields: Object.keys(criteria.filters).sort() });
    return { status: 200, saved };
  });
  res.status(result.status).json(result.saved ?? { error: result.error });
});

router.patch("/settings/lead-assignment-rules/:id", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const updates: Record<string, unknown> = {};
  const b = req.body;
  if (b.criteria !== undefined) {
    try { updates.criteria = parseAssignmentCriteria(b.criteria); }
    catch { res.status(400).json({ error: "INVALID_ASSIGNMENT_CRITERIA" }); return; }
  }
  if (b.name !== undefined) {
    const nextName = String(b.name).trim().slice(0, 200);
    if (!nextName) { res.status(400).json({ error: "name is required" }); return; }
    updates.name = nextName;
  }
  if (b.priority !== undefined && Number.isFinite(Number(b.priority))) updates.priority = Number(b.priority);
  if (b.isActive !== undefined) updates.isActive = !!b.isActive;
  if (b.countries !== undefined) updates.countries = sanitizeStringArray(b.countries);
  if (b.universityIds !== undefined) updates.universityIds = sanitizeIntArray(b.universityIds);
  if (b.cities !== undefined) updates.cities = sanitizeStringArray(b.cities);
  if (b.phoneCodes !== undefined) updates.phoneCodes = sanitizeStringArray(b.phoneCodes);
  if (b.sources !== undefined) updates.sources = sanitizeStringArray(b.sources);
  if (b.staffUserIds !== undefined) {
    const staff = sanitizeIntArray(b.staffUserIds);
    if (staff.length === 0) { res.status(400).json({ error: "At least one staff member is required" }); return; }
    updates.staffUserIds = staff;
    updates.lastAssignedIndex = 0;
  }
  if (b.strategy !== undefined) {
    updates.strategy = VALID_STRATEGIES.includes(b.strategy as any) ? b.strategy : "first";
  }
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
  const updated = await db.transaction(async tx => {
    // A legacy rule cannot bypass its mapping preview via the general editor.
    if (b.criteria !== undefined) {
      const [current] = await tx.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id, id)).for("update");
      if (!current?.criteria) return { conversionRequired: true };
    }
    const [saved] = await tx.update(leadAssignmentRulesTable).set(updates).where(eq(leadAssignmentRulesTable.id, id)).returning();
    if (!saved) return null;
    await writeRuleAudit(tx, req, "update_lead_assignment_rule", id, { changedFields: Object.keys(updates).sort() });
    return saved;
  });
  if (updated && "conversionRequired" in updated) { res.status(409).json({ error: "ASSIGNMENT_CONVERSION_PREVIEW_REQUIRED" }); return; }
  if (!updated) { res.status(404).json({ error: "Rule not found" }); return; }
  res.json(updated);
});

router.delete("/settings/lead-assignment-rules/:id", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const deleted = await db.transaction(async tx => {
    const [removed] = await tx.delete(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.id, id)).returning();
    if (!removed) return null;
    await writeRuleAudit(tx, req, "delete_lead_assignment_rule", id, { name: removed.name });
    return removed;
  });
  if (!deleted) { res.status(404).json({ error: "Rule not found" }); return; }
  res.json({ success: true });
});

export default router;
