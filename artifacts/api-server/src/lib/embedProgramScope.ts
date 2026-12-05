import { and, eq, ilike, inArray, or } from "drizzle-orm";
import { db, programsTable, universitiesTable } from "@workspace/db";
import { isValidEmbedUniversityScope, resolveEmbedUniversityScope, resolveEmbedPresetScopeFilters } from "./embedUniversityScope";
/** Apply the administrator's hard widget scope again at the command boundary.
 * A signed widget token never grants access to a different institution/program.
 */
export async function embedProgramWithinScope(programId: number, preset: unknown, executor: Pick<typeof db, "select"> = db, lock = false) {
    if (!isValidEmbedUniversityScope(preset))
        return false;
    const scope = resolveEmbedUniversityScope(preset), filters = resolveEmbedPresetScopeFilters(preset);
    const conditions = [eq(programsTable.id, programId), eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), eq(universitiesTable.status, "open")];
    if (scope.mode === "selected")
        conditions.push(inArray(programsTable.universityId, scope.universityIds));
    if (filters.country)
        conditions.push(eq(universitiesTable.country, filters.country));
    if (filters.city)
        conditions.push(eq(universitiesTable.city, filters.city));
    if (filters.universityType)
        conditions.push(eq(universitiesTable.universityType, filters.universityType));
    const escape = (s: string) => s.replace(/[\\%_]/g, value => "\\" + value);
    if (filters.level)
        conditions.push(ilike(programsTable.degree, `%${escape(filters.level)}%`));
    if (filters.language)
        conditions.push(ilike(programsTable.language, escape(filters.language)));
    if (filters.field) {
        const fields = filters.field.split(",").map(value => value.trim()).filter(Boolean);
        if (fields.length)
            conditions.push(or(...fields.map(value => ilike(programsTable.field, escape(value))))!);
    }
    const query = executor.select({ id: programsTable.id }).from(programsTable).innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id)).where(and(...conditions)).limit(1);
    return (await (lock ? query.for("share", { of: [programsTable, universitiesTable] }) : query)).length === 1;
}
