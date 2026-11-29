import { Router, type IRouter } from "express";
import { db, websiteBlogCategoriesTable as categories, websiteBlogPostsTable as posts } from "@workspace/db";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { requireAuth, requireRole } from "../lib/auth";
import { invalidatePublicCatalogRenderCache } from "../lib/publicCatalogRenderReadModel";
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
router.use(base, requireAuth, requireRole("super_admin", "admin"));
router.get(base, async (_req, res) => {
  try { res.json(await db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.name))); }
  catch { res.status(503).json({ error: "Categories unavailable" }); }
});
router.get(base + "/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) { res.sendStatus(400); return; }
  try {
    const [category] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
    if (!category) { res.status(404).json({ error: "Category not found" }); return; }
    res.json(category);
  } catch { res.status(503).json({ error: "Categories unavailable" }); }
});
router.all([base, base + "/:id"], async (req, res, next) => {
  if (!["POST", "PUT", "DELETE"].includes(req.method)) { next(); return; }
  const id = req.params.id ? Number(req.params.id) : null;
  if (id !== null && (!Number.isSafeInteger(id) || id < 1)) { res.sendStatus(400); return; }
  const parsed = req.method === "DELETE" ? null : input.safeParse(req.body);
  if (parsed && !parsed.success) { res.status(400).json({ error: "Invalid category fields" }); return; }
  try {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'))`);
      const all = await tx.select().from(categories);
      const existing = id ? all.find(category => category.id === id) : null;
      if (id && !existing) throw new Error("NOT_FOUND");
      if (req.method === "DELETE") {
        if (all.some(category => category.parentId === id)) throw new Error("CATEGORY_IN_USE");
        const assigned = await tx.select({ id: posts.id }).from(posts).where(eq(posts.categoryId, id!)).limit(1);
        if (assigned.length) throw new Error("CATEGORY_IN_USE");
        await tx.delete(categories).where(eq(categories.id, id!));
        return { success: true };
      }
      const data = parsed!.success ? parsed!.data : null;
      if (!data) throw new Error("INVALID");
      const parent = data.parentId === undefined ? existing?.parentId ?? null : data.parentId;
      if (parent && !all.some(category => category.id === parent)) throw new Error("INVALID_PARENT");
      if (id && (parent === id || blogCategoryTrail(all, parent).some(category => category.id === id))) throw new Error("CATEGORY_CYCLE");
      const values = { ...data, parentId: parent, updatedAt: new Date() };
      return id ? (await tx.update(categories).set(values).where(eq(categories.id, id)).returning())[0]
        : (await tx.insert(categories).values(values).returning())[0];
    });
    invalidatePublicCatalogRenderCache({});
    res.status(req.method === "POST" ? 201 : 200).json(result);
  } catch (error) {
    const e = error as { message?: string; code?: string; cause?: { code?: string } };
    const code = e.code ?? e.cause?.code;
    res.status(e.message === "NOT_FOUND" ? 404 : ["23503", "23505", "23514"].includes(code ?? "")
      || ["CATEGORY_IN_USE", "INVALID_PARENT", "CATEGORY_CYCLE"].includes(e.message ?? "") ? 409 : 503)
      .json({ error: e.message === "NOT_FOUND" ? "Category not found" : "Category conflicts with existing categories or articles" });
  }
});
export default router;
