import { createContext, useContext, useId, type ReactNode } from "react";

const FilterControlId = createContext<string | undefined>(undefined);

export function useFilterControlId() {
  return useContext(FilterControlId);
}

// Both Radix Select and the searchable multi-select forward this id to
// the actual button, so its label stays associated when options are portaled.
export function ListFilterField({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium">{label}</label>
      <FilterControlId.Provider value={id}>{children}</FilterControlId.Provider>
    </div>
  );
}
