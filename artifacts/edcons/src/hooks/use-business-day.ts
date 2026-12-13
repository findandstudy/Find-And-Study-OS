import { useEffect, useState } from "react";

import { businessDate as businessDay } from "@workspace/i18n";

// A suspended tab can miss the date change. Update immediately on return.
export function useBusinessDay() {
  const [day, setDay] = useState(() => businessDay());
  useEffect(() => {
    const refresh = () => { if (!document.hidden) setDay(businessDay()); };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return day;
}
