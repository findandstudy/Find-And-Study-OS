/** Release long-lived HTTP connections in background tabs. On HTTP/1.1,
 * idle SSE streams otherwise exhaust the origin's connection pool and block
 * navigation/API requests in other tabs. Re-entry must refresh missed data. */
export function whilePageVisible(
  start: () => () => void,
  page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> = document,
  browser: Pick<Window, "navigator" | "addEventListener" | "removeEventListener"> | undefined = typeof window === "undefined" ? undefined : window,
): () => void {
  let stop: (() => void) | undefined;
  const sync = () => {
    if (page.visibilityState === "hidden" || browser?.navigator.onLine === false) {
      const cleanup = stop;
      stop = undefined;
      cleanup?.();
    } else if (!stop) {
      stop = start();
    }
  };
  page.addEventListener("visibilitychange", sync);
  browser?.addEventListener("online", sync);
  browser?.addEventListener("offline", sync);
  sync();
  return () => {
    page.removeEventListener("visibilitychange", sync);
    browser?.removeEventListener("online", sync);
    browser?.removeEventListener("offline", sync);
    const cleanup = stop;
    stop = undefined;
    cleanup?.();
  };
}

/** Schedule the next refresh only after the previous request has settled. */
export function pollWhileVisible(run: (signal: AbortSignal, quiet: boolean) => Promise<void>, delay: number) {
  let loaded = false;
  return whilePageVisible(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await run(controller.signal, loaded);
      if (controller.signal.aborted) return;
      loaded = true;
      timer = setTimeout(poll, delay);
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  });
}
