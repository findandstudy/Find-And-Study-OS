import { crmAction } from "../lib/auth";
import { lockWriteActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { catalogId, lockDocumentTypes, parseDocumentRequirements } from "../lib/documentRequirementInput";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { Router, type IRouter } from "express";
import { db, degreeDocumentRequirementsTable, catalogOptionsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { MANAGER_ROLES } from "../lib/roles";

const router: IRouter = Router();

// GET — by catalog option id (admin/staff use)
router.get("/catalog-options/:id/document-requirements", crmAction("course_finder.access", "catalog.view", "documents.view"), requireAuth, async (req, res): Promise<void> => {
  const id = catalogId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const rows = await db.select().from(degreeDocumentRequirementsTable)
    .where(eq(degreeDocumentRequirementsTable.catalogOptionId, id))
    .orderBy(degreeDocumentRequirementsTable.sortOrder);
  res.json(rows);
});

// GET — by degree value (used by Add Student form when only the value string is in hand)
router.get("/degrees/by-value/:value/document-requirements", crmAction("course_finder.access", "catalog.view", "documents.view"), requireAuth, async (req, res): Promise<void> => {
  const raw = String(req.params.value || "").trim();
  if (!raw) { res.status(400).json({ error: "Invalid value" }); return; }
  const [opt] = await db.select({ id: catalogOptionsTable.id }).from(catalogOptionsTable)
    .where(and(eq(catalogOptionsTable.category, "degree"), eq(catalogOptionsTable.value, raw)));
  if (!opt) { res.json([]); return; }
  const rows = await db.select().from(degreeDocumentRequirementsTable)
    .where(eq(degreeDocumentRequirementsTable.catalogOptionId, opt.id))
    .orderBy(degreeDocumentRequirementsTable.sortOrder);
  res.json(rows);
});

router.put("/catalog-options/:id/document-requirements", requireAuth, requireRole(...MANAGER_ROLES),
  requirePermission("catalog.edit"), async (req, res): Promise<void> => {
    const id = catalogId(req.params.id);
    const cleaned = parseDocumentRequirements(req.body);
    if (id === null || !cleaned) { res.status(400).json({ error: "Invalid document requirements" }); return; }
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      // Serialize complete replacements, including when there are no child rows yet.
      const [parent] = await tx.select({ id: catalogOptionsTable.id, category: catalogOptionsTable.category })
        .from(catalogOptionsTable).where(eq(catalogOptionsTable.id, id)).for("update");
      if (!parent) return { status: 404, error: "Catalog option not found" };
      if (parent.category !== "degree") return { status: 400, error: "A degree is required" };
      if (!await lockDocumentTypes(tx, cleaned)) return { status: 400, error: "Unknown or inactive document type" };
      const match = eq(degreeDocumentRequirementsTable.catalogOptionId, id);
      await tx.delete(degreeDocumentRequirementsTable).where(match);
      if (cleaned.length) {
        await tx.insert(degreeDocumentRequirementsTable).values(cleaned.map(row => ({ ...row, catalogOptionId: id })));
      }
      await writeAuditInTransaction(tx, req.user!.id, "update_degree_document_requirements",
        "catalog_option", id, { count: cleaned.length }, req.ip);
      const rows = await tx.select().from(degreeDocumentRequirementsTable).where(match)
        .orderBy(degreeDocumentRequirementsTable.sortOrder);
      return { status: 200, rows };
    });
    res.status(result.status).json(result.rows ?? { error: result.error });
  });

router.use(handleWriteAuthorityError);
export default router;
