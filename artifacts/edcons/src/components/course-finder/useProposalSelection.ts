import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalAdjustments } from "@/lib/proposalFeeAdjustment";

// Matches the Course Finder API's maximum page size. Selection is bounded
// independently of pagination, and never reconstructed from other queries.
export const PROPOSAL_LIMIT = 500;

export function useProposalSelection<T extends { id: number }>(
  scope: string,
  onLimit: () => void,
  onFailure: () => void,
) {
  const [selection, setSelection] = useState(() => new Map<number, T>());
  const [adjustments, setAdjustments] = useState<ProposalAdjustments>({});
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const request = useRef<AbortController | null>(null);

  const replace = useCallback((next: Map<number, T>) => {
    request.current?.abort();
    request.current = null;
    setSelecting(false);
    setEditing(false);
    setAdjustments({});
    if (!next.size) setHidden(false);
    setSelection(next);
  }, []);

  // Scope includes the applicant, role and filters, but not the page or view.
  useEffect(() => {
    replace(new Map());
    return () => request.current?.abort();
  }, [scope, replace]);

  function toggle(rows: T[]) {
    if (!rows.length) return;
    const remove = rows.every(row => selection.has(row.id));
    const next = new Map(selection);
    for (const row of rows) {
      if (remove) next.delete(row.id);
      else next.set(row.id, row);
    }
    if (next.size > PROPOSAL_LIMIT) return onLimit();
    replace(next);
  }

  async function selectAll(load: (signal: AbortSignal) => Promise<T[]>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSelecting(true);
    try {
      const rows = await load(controller.signal);
      if (controller.signal.aborted) return;
      if (!rows.length || rows.length > PROPOSAL_LIMIT) return onFailure();
      replace(new Map(rows.map(row => [row.id, row])));
    } catch {
      if (!controller.signal.aborted) onFailure();
    } finally {
      if (request.current === controller) {
        request.current = null;
        setSelecting(false);
      }
    }
  }

  return {
    ids: useMemo(() => new Set(selection.keys()), [selection]),
    programs: useMemo(() => [...selection.values()], [selection]),
    selecting, selectAll, toggle,
    clear: () => replace(new Map()),
    hidden, editing, setEditing, adjustments,
    hide(value: boolean) {
      setHidden(value);
      if (value) {
        setAdjustments({});
        setEditing(false);
      }
    },
    apply(values: ProposalAdjustments) {
      setAdjustments(values);
      setEditing(false);
    },
  };
}
