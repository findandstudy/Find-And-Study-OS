import { createContext, useContext, useState, useEffect, type ReactNode } from "react";
import { businessDate as businessDay } from "@workspace/i18n";
import { useBusinessDay } from "@/hooks/use-business-day";

const STORAGE_KEY = "edcons_selected_season";
const currentYear = businessDay().slice(0, 4);
const validYear = (s: unknown): s is string => typeof s === "string" && /^[1-9]\d{3}$/.test(s);
const BASE_URL = (typeof import.meta !== "undefined" && import.meta.env?.BASE_URL?.replace(/\/$/, "")) || "";

const defaultYears = Array.from({ length: 6 }, (_, i) =>
  String(Number(currentYear) - 2 + i)
);

type SeasonContextType = {
  season: string;
  selectedSeason?: string;
  today: string;
  setSeason: (s: string) => void;
  availableYears: string[];
};

const SeasonContext = createContext<SeasonContextType>({
  season: currentYear,
  today: businessDay(),
  setSeason: () => {},
  availableYears: defaultYears,
});

export function SeasonProvider({ children }: { children: ReactNode }) {
  const today = useBusinessDay();
  const [current, setCurrent] = useState(today.slice(0, 4));
  const [selectedSeason, setSeasonState] = useState<string | undefined>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return validYear(stored) ? stored : undefined;
    } catch {
      return undefined;
    }
  });
  const season = selectedSeason ?? current;

  const [availableYears, setAvailableYears] = useState<string[]>(defaultYears);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${BASE_URL}/api/settings/available-years`, { signal: controller.signal, cache: "no-store" })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (controller.signal.aborted || !Array.isArray(data?.years)) return;
        const years = data.years.map(String).filter(validYear);
        if (years.length) {
          setAvailableYears(years);
          setCurrent(validYear(data.currentSeason) ? data.currentSeason : today.slice(0, 4));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [today]);

  const setSeason = (s: string) => {
    if (!validYear(s)) return;
    setSeasonState(s);
    try {
      localStorage.setItem(STORAGE_KEY, s);
    } catch {}
  };

  return (
    <SeasonContext.Provider value={{ season, selectedSeason, today, setSeason,
      availableYears: availableYears.includes(season) ? availableYears : [...availableYears, season].sort() }}>
      {children}
    </SeasonContext.Provider>
  );
}

export function useSeason() {
  return useContext(SeasonContext);
}
