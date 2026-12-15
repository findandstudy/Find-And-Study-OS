import { crmAction } from "../lib/auth";
import { Router, type IRouter } from "express";
import { db, websiteBlogCategoriesTable as categories, websiteBlogPostsTable as posts } from "@workspace/db";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { requireAuth, requireRole } from "../lib/auth";
import { invalidatePublicCatalogRenderCache } from "../lib/publicCatalogRenderReadModel";
import { lockWebsiteAdmin } from "../lib/websiteTranslationAuthority";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { WriteAuthorityChanged } from "../lib/writeAuthority";
import { blogCategoryTrail } from "@workspace/api-zod";

const router: IRouter = Router();
const base = "/website/blog-categories";
const input = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  parentId: z.number().int().positive().nullable().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
}).strict();
router.use(base, requireAuth, requireRole("super_admin", "admin"), async (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    await db.transaction(tx => lockWebsiteAdmin(tx, req.user!.id, req));
    next();
  } catch (error) {
    res.status(error instanceof WriteAuthorityChanged ? 403 : 503).json({ error: "Categories unavailable" });
  }
});
router.get(base, crmAction("catalog.view"), async (_req, res) => {
  try { res.json(await db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.name))); }
  catch { res.status(503).json({ error: "Categories unavailable" }); }
});
router.get(base + "/:id", crmAction("catalog.view"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) { res.sendStatus(400); return; }
  try {
    const [category] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    if (!category) { res.status(404).json({ error: "Category not found" }); return; }
    res.json(category);
  } catch { res.status(503).json({ error: "Categories unavailable" }); }
});
router.all([base, base + "/:id"], crmAction("catalog.edit"), async (req, res, next) => {
  if (!["POST", "PUT", "DELETE"].includes(req.method)) { next(); return; }
  const hasId = req.params.id !== undefined;
  if (hasId === (req.method === "POST")) { res.sendStatus(405); return; }
  const id = hasId ? Number(req.params.id) : null;
  if (id !== null && (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647)) { res.sendStatus(400); return; }
  const parsed = req.method === "DELETE" ? null : input.safeParse(req.body);
  if (parsed && !parsed.success) { res.status(400).json({ error: "Invalid category fields" }); return; }
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'))`);
      const actor = req.user!.id;
      await lockWebsiteAdmin(tx, actor, req);
      const record = async (action: "create" | "update" | "delete", categoryId: number) => {
        await writeAuditInTransaction(tx, actor, "cms.blog_category." + action, "website_blog_categories", categoryId);
        await lockWebsiteAdmin(tx, actor, req);
      };
      const all = await tx.select().from(categories);
      const existing = id ? all.find(category => category.id === id) : null;
      if (id && !existing) throw new Error("NOT_FOUND");
      if (req.method === "DELETE") {
        if (!id) throw new Error("NOT_FOUND");
        const [locked] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, id)).for("update");
        if (!locked) throw new Error("NOT_FOUND");
        if (all.some(category => category.parentId === id)) throw new Error("CATEGORY_IN_USE");
        const assigned = await tx.select({ id: posts.id }).from(posts).where(eq(posts.categoryId, id!)).limit(1);
        if (assigned.length) throw new Error("CATEGORY_IN_USE");
        await tx.delete(categories).where(eq(categories.id, id));
        await record("delete", id);
        return { success: true };
      }
      const data = parsed!.success ? parsed!.data : null;
      if (!data) throw new Error("INVALID");
      const parent = data.parentId === undefined ? existing?.parentId ?? null : data.parentId;
      if (parent && !all.some(category => category.id === parent)) throw new Error("INVALID_PARENT");
      if (id && (parent === id || blogCategoryTrail(all, parent).some(category => category.id === id))) throw new Error("CATEGORY_CYCLE");
      const values = { ...data, parentId: parent, updatedAt: new Date() };
      const saved = id ? (await tx.update(categories).set(values).where(eq(categories.id, id)).returning())[0]
        : (await tx.insert(categories).values(values).returning())[0];
      if (!saved) throw new Error("NOT_FOUND");
      await record(id ? "update" : "create", saved.id);
      return saved;
    });
    invalidatePublicCatalogRenderCache({});
    res.status(req.method === "POST" ? 201 : 200).json(result);
  } catch (error) {
    if (error instanceof WriteAuthorityChanged) { res.sendStatus(403); return; }
    const e = error as { message?: string; code?: string; cause?: { code?: string } };
    const code = e.code ?? e.cause?.code;
    res.status(e.message === "NOT_FOUND" ? 404 : ["23503", "23505", "23514"].includes(code ?? "")
      || ["CATEGORY_IN_USE", "INVALID_PARENT", "CATEGORY_CYCLE"].includes(e.message ?? "") ? 409 : 503)
      .json({ error: e.message === "NOT_FOUND" ? "Category not found" : "Category conflicts with existing categories or articles" });
  }
});
export default router;
