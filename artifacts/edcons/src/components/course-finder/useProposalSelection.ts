import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalAdjustments } from "@/lib/proposalFeeAdjustment";

import { PROPOSAL_LIMIT } from "./proposalBatch";

export function useProposalSelection<T extends { id: number }>(
  scope: string,
  onLimit: () => void,
  onFailure: () => void,
) {
  const [selection, setSelection] = useState(() => new Map<number, T>());
  const [adjustments, setAdjustments] = useState<ProposalAdjustments>({});
  const [hidden, setHidden] = useState(false);
  const [editing, setEditing] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const request = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setProgress(null);
  }, []);

  const replace = useCallback((next: Map<number, T>) => {
    cancel();
    setEditing(false);
    setAdjustments({});
    if (!next.size) setHidden(false);
    setSelection(next);
  }, [cancel]);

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

  async function selectAll(load: (signal: AbortSignal, progress: (loaded: number) => void) => Promise<T[]>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setProgress(0);
    try {
      const rows = await load(controller.signal, loaded => {
        if (!controller.signal.aborted) setProgress(loaded);
      });
      if (controller.signal.aborted) return;
      if (!rows.length || rows.length > PROPOSAL_LIMIT) return onFailure();
      const next = new Map(rows.map(row => [row.id, row] as const));
      if (next.size !== rows.length) return onFailure();
      replace(next);
    } catch {
      if (!controller.signal.aborted) onFailure();
    } finally {
      if (request.current === controller) {
        request.current = null;
        setProgress(null);
      }
    }
  }

  return {
    ids: useMemo(() => new Set(selection.keys()), [selection]),
    programs: useMemo(() => [...selection.values()], [selection]),
    selecting: progress !== null, progress, cancel, selectAll, toggle,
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
