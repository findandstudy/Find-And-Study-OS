import { crmAction } from "../lib/auth";
import { lockWriteActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { catalogId, lockDocumentTypes, parseDocumentRequirements } from "../lib/documentRequirementInput";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { Router, type IRouter } from "express";
import { db, programDocumentRequirementsTable, programsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { MANAGER_ROLES } from "../lib/roles";
import { getEffectiveDocRequirements } from "../lib/effectiveDocRequirements";

const router: IRouter = Router();

router.get("/programs/:id/document-requirements", crmAction("catalog.view", "documents.view", "applications.view", "course_finder.access"), requireAuth, async (req, res): Promise<void> => {
  const id = catalogId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const rows = await db.select().from(programDocumentRequirementsTable)
    .where(eq(programDocumentRequirementsTable.programId, id))
    .orderBy(programDocumentRequirementsTable.sortOrder);
  res.json(rows);
});

// Public effective read endpoint. Program-specific requirements are merged
// with the Required Documents rules configured for the program's degree.
// This is the same source used by the server-side creation and portal gates,
// so the applicant never sees a weaker checklist than the backend enforces.
router.get("/public/programs/:id/document-requirements", async (req, res): Promise<void> => {
  const id = catalogId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const [prog] = await db.select({
    id: programsTable.id,
    isActive: programsTable.isActive,
    degree: programsTable.degree,
  })
    .from(programsTable).where(eq(programsTable.id, id));
  if (!prog || !prog.isActive) { res.status(404).json({ error: "Program not found" }); return; }
  const rows = await getEffectiveDocRequirements({
    programId: id,
    level: prog.degree,
  });
  res.json(rows);
});

router.put("/programs/:id/document-requirements", requireAuth, requireRole(...MANAGER_ROLES),
  requirePermission("catalog.edit"), async (req, res): Promise<void> => {
    const id = catalogId(req.params.id);
    const cleaned = parseDocumentRequirements(req.body);
    if (id === null || !cleaned) { res.status(400).json({ error: "Invalid document requirements" }); return; }
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["catalog.edit"]);
      // Serialize complete replacements, including when there are no child rows yet.
      const [parent] = await tx.select({ id: programsTable.id })
        .from(programsTable).where(eq(programsTable.id, id)).for("update");
      if (!parent) return { status: 404, error: "Program not found" };
      if (!await lockDocumentTypes(tx, cleaned)) return { status: 400, error: "Unknown or inactive document type" };
      const match = eq(programDocumentRequirementsTable.programId, id);
      await tx.delete(programDocumentRequirementsTable).where(match);
      if (cleaned.length) {
        await tx.insert(programDocumentRequirementsTable).values(cleaned.map(row => ({ ...row, programId: id })));
      }
      await writeAuditInTransaction(tx, req.user!.id, "update_program_document_requirements",
        "program", id, { count: cleaned.length }, req.ip);
      const rows = await tx.select().from(programDocumentRequirementsTable).where(match)
        .orderBy(programDocumentRequirementsTable.sortOrder);
      return { status: 200, rows };
    });
    res.status(result.status).json(result.rows ?? { error: result.error });
  });

router.use(handleWriteAuthorityError);
export default router;
