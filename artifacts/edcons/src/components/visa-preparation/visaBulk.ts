/** A filtered selection never includes hidden or removed records. */
export function visibleSelection(
  ids: readonly string[],
  selected: ReadonlySet<string>,
) {
  return ids.filter((id) => selected.has(id));
}

/** CSV is a summary, never an executable spreadsheet or raw document export. */
export function visaCsv(rows: readonly (readonly unknown[])[]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            let text = String(value ?? "");
            if (/^[\s\uFEFF]*[=+@\-]/u.test(text) || /^[\t\r\n]/.test(text))
              text = "'" + text;
            return '"' + text.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n")
  );
}

export type VisaBulkResult = {
  done: string[];
  failed?: { id: string; error: unknown };
  pending: string[];
};
/** Existing server authorization/CAS is rechecked per row. Stop at the first failure;
 * never retry an ambiguous write or continue with an assumed revision. */
export async function runVisaBulk(
  ids: readonly string[],
  revision: number,
  execute: (id: string, revision: number) => Promise<number>,
): Promise<VisaBulkResult> {
  if (!ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
    throw new Error("invalid_selection");
  const done: string[] = [];
  for (const [index, id] of ids.entries()) {
    try {
      const next = await execute(id, revision);
      if (!Number.isInteger(next) || next < revision)
        throw new Error("invalid_revision");
      revision = next;
      done.push(id);
    } catch (error) {
      return { done, failed: { id, error }, pending: ids.slice(index + 1) };
    }
  }
  return { done, pending: [] };
}
