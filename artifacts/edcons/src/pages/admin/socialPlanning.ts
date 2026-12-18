export type PlanTarget = {
  accountId: string;
  channel: string;
  locale?: string;
  name: string;
  caption: string | null;
};

export type Selection = Record<string, Pick<PlanTarget,"channel"> & Partial<Pick<PlanTarget,"name"|"caption"|"locale">>>;

// A reschedule starts with just the prior channel. Once shown, bind each
// selection to the exact account name and approved copy the planner reviewed.
export function reconcileSelection(selection: Selection, rows: PlanTarget[], accountId?: string): Selection {
  const next: Selection = {};
  let changed = false;
  for (const [id, choice] of Object.entries(selection)) {
    const row = rows.find(r => r.accountId === id && r.channel === choice.channel && r.locale === choice.locale);
    if (!row || (accountId && accountId !== id) ||
        (choice.name !== undefined && (choice.name !== row.name || choice.caption !== row.caption))) {
      changed = true;
      continue;
    }
    if (choice.name === undefined) {
      changed = true;
      next[id] = row;
    } else next[id] = choice;
  }
  return changed ? next : selection;
}
