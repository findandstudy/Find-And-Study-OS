// Bound each request to the existing Course Finder API limit. The public
// endpoint's page size and the number of cards mounted by React stay small.
export const PROPOSAL_PAGE_SIZE = 500;
export const PROPOSAL_LIMIT = 5_000;

type Batch<T> = { data: T[]; meta: { page: number; limit: number; total: number; totalPages: number } };

// Commit one complete set in catalogue order, even if requests finish out of order.
export async function firstMatchingPrograms<T extends { id: number }>(
  total: number,
  signal: AbortSignal,
  load: (page: number, size: number, signal: AbortSignal) => Promise<Batch<T>>,
  onProgress: (loaded: number) => void,
): Promise<T[]> {
  if (!Number.isSafeInteger(total) || total < 1) throw new Error("Invalid catalogue total");
  const target = Math.min(total, PROPOSAL_LIMIT);
  const pageCount = Math.ceil(target / PROPOSAL_PAGE_SIZE);
  const rows = new Array<T>(target);
  const seen = new Set<number>();
  let next = 1;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });

  async function readPages() {
    while (next <= pageCount) {
      controller.signal.throwIfAborted();
      const page = next++;
      const offset = (page - 1) * PROPOSAL_PAGE_SIZE;
      const { data, meta } = await load(page, PROPOSAL_PAGE_SIZE, controller.signal);
      controller.signal.throwIfAborted();
      if (meta.total !== total || meta.page !== page || meta.limit !== PROPOSAL_PAGE_SIZE ||
          meta.totalPages !== Math.ceil(total / PROPOSAL_PAGE_SIZE) ||
          data.length !== Math.min(PROPOSAL_PAGE_SIZE, target - offset)) {
        throw new Error("Catalogue changed during selection");
      }
      for (const [index, row] of data.entries()) {
        if (!Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id)) {
          throw new Error("Unexpected programme in selection");
        }
        seen.add(row.id);
        rows[offset + index] = row;
      }
      onProgress(seen.size);
    }
  }

  try {
    await Promise.all([readPages(), readPages()]);
    return rows;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}
