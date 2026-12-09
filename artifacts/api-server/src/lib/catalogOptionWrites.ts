import { eq, sql } from "drizzle-orm";
import { catalogOptionsTable, type CatalogOption } from "@workspace/db";
import { academicExamRule, examRule } from "@workspace/api-zod/exams";
import { gradeRule } from "@workspace/api-zod/grades";
import { catalogueText } from "@workspace/api-zod/university-partner-intake";
import { invalidateCurrencyCatalog } from "./currencyCatalog";
import { invalidateDocCatalog } from "./docCatalog";
import { writeAuditInTransaction, type AuditTransaction } from "./transactionAudit";

export const catalogOptionCategories = ["grading_systems", "exams", "academic_exams", "degree", "language",
  "duration", "fee_type", "intake", "field", "university_type", "documents", "currency"] as const;
export type CatalogOptionCategory = typeof catalogOptionCategories[number];
type Input = { value?: unknown; sortOrder?: unknown; isActive?: unknown; metadata?: unknown };
type Actor = { id: number; ip?: string };

export class CatalogOptionWriteError extends Error {
  constructor(readonly status: number, readonly code: "invalid" | "duplicate" | "missing" | "changed", message: string) {
    super(message);
  }
}

const examParser = (category: string) => category === "exams" ? examRule : category === "academic_exams" ? academicExamRule : undefined;
const invalid = (message: string) => new CatalogOptionWriteError(400, "invalid", message);

async function lockOptions(tx: AuditTransaction, category: string) {
  if (examParser(category)) await tx.execute(sql`SELECT pg_advisory_xact_lock(61742, 930)`);
  else if (category === "grading_systems") await tx.execute(sql`SELECT pg_advisory_xact_lock(61742, 931)`);
  else await tx.execute(sql`SELECT pg_advisory_xact_lock(61743, hashtext(${category}))`);
}

function definition(category: string, { value, metadata, isActive }: Input, current?: CatalogOption) {
  const parse = examParser(category);
  const name = value ?? current?.value;
  const raw = metadata === undefined ? current?.metadata : metadata;
  if (parse) {
    const rule = parse(raw);
    if (!rule || current && parse(current.metadata)?.code !== rule.code ||
      typeof name !== "string" || !name.trim() || name.length > 100 ||
      isActive !== undefined && typeof isActive !== "boolean") throw invalid("Invalid exam definition; an existing code is immutable");
    return { value: name.trim(), metadata: rule, identity: rule.code };
  }
  if (category === "grading_systems") {
    const rule = gradeRule(raw);
    if (!rule || current && gradeRule(current.metadata)?.scale !== rule.scale ||
      typeof name !== "string" || !name.trim() || name.length > 80 ||
      isActive !== undefined && typeof isActive !== "boolean") throw invalid("Invalid grading system; an existing denominator is immutable");
    return { value: name.trim(), metadata: rule, identity: rule.scale };
  }
  if (typeof name !== "string" || !name.trim()) throw invalid("category and value are required");
  return { value: name, metadata: raw as CatalogOption["metadata"] | undefined, identity: catalogueText(name) };
}

async function checkDuplicate(tx: AuditTransaction, category: string, identity: string | number, except?: number) {
  const parse = examParser(category);
  const current = await tx.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category, category));
  const duplicate = current.some(option => option.id !== except && identity === (parse ? parse(option.metadata)?.code :
    category === "grading_systems" ? gradeRule(option.metadata)?.scale : catalogueText(option.value)));
  if (duplicate) throw new CatalogOptionWriteError(409, "duplicate", parse ? "Exam code already exists" :
    category === "grading_systems" ? "Grading scale already exists" : "Catalogue option already exists (including inactive options)");
}

export async function createCatalogOption(tx: AuditTransaction, category: CatalogOptionCategory, input: Input, actor: Actor) {
  const sortOrder = input.sortOrder ?? 0;
  if (typeof sortOrder !== "number" || !Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) throw invalid("Invalid sort order");
  const fields = definition(category, input);
  await lockOptions(tx, category);
  await checkDuplicate(tx, category, fields.identity);
  const [created] = await tx.insert(catalogOptionsTable).values({
    category, value: fields.value, metadata: fields.metadata, sortOrder,
  }).returning();
  await writeAuditInTransaction(tx, actor.id, "create_catalog_option", "catalog_option", created.id, { category, value: created.value }, actor.ip);
  return created;
}

export async function updateCatalogOption(
  tx: AuditTransaction, id: number, input: Input, actor: Actor,
  expected?: { category: CatalogOptionCategory; updatedAt: string },
) {
  const [reference] = await tx.select({ category: catalogOptionsTable.category }).from(catalogOptionsTable).where(eq(catalogOptionsTable.id, id));
  if (!reference || expected && reference.category !== expected.category) throw new CatalogOptionWriteError(404, "missing", "Catalogue option not found");
  await lockOptions(tx, reference.category);
  const [current] = await tx.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.id, id)).for("update");
  if (!current) throw new CatalogOptionWriteError(404, "missing", "Catalogue option not found");
  if (expected && (!current.isActive || current.updatedAt.toISOString() !== expected.updatedAt)) {
    throw new CatalogOptionWriteError(409, "changed", "Catalogue option has changed");
  }
  if (input.sortOrder !== undefined && (typeof input.sortOrder !== "number" || !Number.isSafeInteger(input.sortOrder) ||
    input.sortOrder < 0 || input.sortOrder > 10000)) throw invalid("Invalid sort order");
  const definitionInput = expected && input.metadata && typeof input.metadata === "object" ?
    { ...input, metadata: { ...current.metadata, ...input.metadata } } : input;
  const next = definition(current.category, definitionInput, current);
  if (next.value !== current.value && catalogueText(next.value) !== catalogueText(current.value) &&
    !examParser(current.category) && current.category !== "grading_systems") await checkDuplicate(tx, current.category, next.identity, id);
  const updates: Partial<typeof catalogOptionsTable.$inferInsert> = {};
  if (input.value !== undefined) updates.value = next.value;
  if (input.metadata !== undefined) updates.metadata = next.metadata;
  if (input.isActive !== undefined) updates.isActive = input.isActive as boolean;
  if (input.sortOrder !== undefined) updates.sortOrder = input.sortOrder as number;
  if (!Object.keys(updates).length) return current;
  const [saved] = await tx.update(catalogOptionsTable).set(updates).where(eq(catalogOptionsTable.id, id)).returning();
  await writeAuditInTransaction(tx, actor.id, "update_catalog_option", "catalog_option", saved.id,
    { category: saved.category, before: { value: current.value, metadata: current.metadata, sortOrder: current.sortOrder },
      after: { value: saved.value, metadata: saved.metadata, sortOrder: saved.sortOrder } }, actor.ip);
  return saved;
}

export function invalidateCatalogOption(category: string) {
  if (category === "documents") invalidateDocCatalog();
  if (category === "currency") invalidateCurrencyCatalog();
}
