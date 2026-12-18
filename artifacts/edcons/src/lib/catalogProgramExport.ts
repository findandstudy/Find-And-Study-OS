const PROGRAM_EXPORT_BATCH_SIZE = 100;

export async function fetchSelectedPrograms<T extends { id: number }>(
  selection: ReadonlySet<number>,
  fetchPage: (url: string) => Promise<{ data: T[] }>,
): Promise<T[]> {
  const ids = [...selection];
  const programs: T[] = [];

  for (let offset = 0; offset < ids.length; offset += PROGRAM_EXPORT_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + PROGRAM_EXPORT_BATCH_SIZE);
    const params = new URLSearchParams({ ids: batch.join(","), limit: String(batch.length) });
    const { data } = await fetchPage(`/api/programs?${params}`);
    const byId = new Map(data.map(program => [program.id, program]));

    if (data.length !== batch.length || batch.some(id => !byId.has(id))) {
      throw new Error("Some selected programs are no longer available");
    }

    for (const id of batch) programs.push(byId.get(id)!);
  }

  return programs;
}
