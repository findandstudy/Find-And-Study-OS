import { catalogOptionsTable, type db } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod/v4";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function catalogId(value: unknown): number | null {
  return typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647
    ? Number(value) : null;
}

// Whole-list replacement must reject a single bad item before removing any row.
// An explicit empty array is the only way to remove every requirement.
export function parseDocumentRequirements(input: unknown) {
  const body = z.object({
    requirements: z.array(z.object({
      documentType: z.string().trim().min(1).max(255),
      mandatory: z.boolean().default(false),
      sortOrder: z.number().int().min(0).max(2147483647).optional(),
    }).strict()).max(500),
  }).strict().safeParse(input);
  if (!body.success) return null;
  const rows = body.data.requirements;
  if (new Set(rows.map(row => row.documentType)).size !== rows.length) return null;
  return rows.map((row, index) => ({ ...row, sortOrder: row.sortOrder ?? index }));
}

export async function lockDocumentTypes(tx: Transaction, rows: { documentType: string }[]) {
  if (!rows.length) return true;
  const types = await tx.select({ key: catalogOptionsTable.value }).from(catalogOptionsTable)
    .where(and(eq(catalogOptionsTable.category, "documents"), eq(catalogOptionsTable.isActive, true),
      inArray(catalogOptionsTable.value, rows.map(row => row.documentType))))
    .orderBy(catalogOptionsTable.id).for("share");
  return new Set(types.map(row => row.key)).size === rows.length;
}
