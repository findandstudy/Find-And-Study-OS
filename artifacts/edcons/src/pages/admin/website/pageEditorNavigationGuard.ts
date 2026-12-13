type EditorNavigation = EventTarget & {
  traverseTo: (key: string) => { finished: Promise<unknown> };
};

export function supportsPageEditorHistoryGuard(target: Window): boolean {
  const navigation = (target as Window & { navigation?: EditorNavigation }).navigation;
  return typeof navigation?.addEventListener === "function" && typeof navigation.traverseTo === "function";
}

/** Page-editor lifetime only; no routing policy or persisted content is changed. */
export function installPageEditorNavigationGuard(
  target: Window,
  hasUnsavedChanges: () => boolean,
  confirmLeave: () => Promise<boolean>,
  isSaving: () => boolean = () => false,
): () => void {
  const history = target.history;
  const navigation = supportsPageEditorHistoryGuard(target) ? (target as Window & { navigation?: EditorNavigation }).navigation : undefined;
  const pushState = history.pushState;
  const replaceState = history.replaceState;
  let currentUrl = target.location.href;
  let currentState = history.state;
  let approvedClick = false;
  let approvedTraversal: string | null = null;
  let pending = false;
  let disposed = false;

  const changesPage = (url?: string | URL | null) => {
    if (url == null) return false;
    const next = new URL(String(url), target.location.href);
    const current = new URL(currentUrl);
    return next.origin !== current.origin || next.pathname !== current.pathname || next.search !== current.search;
  };
  function requestLeave(resume: () => void) {
    if (pending || isSaving()) return;
    const origin = currentUrl;
    pending = true;
    void Promise.resolve().then(confirmLeave).then(approved => {
      if (approved && !disposed && !isSaving() && currentUrl === origin && target.location.href === origin) resume();
    }).catch(() => {
      // A cancelled dialog or failed navigation leaves the draft available.
    }).finally(() => { pending = false; });
  }

  function writeHistory(original: History["pushState"], state: unknown, title: string, url?: string | URL | null) {
    original.call(history, state, title, url);
    currentUrl = target.location.href;
    currentState = history.state;
  }

  const wrap = (original: History["pushState"]): History["pushState"] => function (state, title, url) {
    if (changesPage(url)) {
      if (isSaving()) return;
      if (hasUnsavedChanges() && !approvedClick) {
        const destination = new URL(String(url), currentUrl);
        requestLeave(() => {
          writeHistory(original, state, title, destination);
          target.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
        });
        return;
      }
    }
    writeHistory(original, state, title, url);
  };
  const guardedPush = wrap(pushState);
  const guardedReplace = wrap(replaceState);
  history.pushState = guardedPush;
  history.replaceState = guardedReplace;

  const beforeUnload = (event: BeforeUnloadEvent) => {
    if ((!hasUnsavedChanges() && !isSaving()) || (approvedClick && !isSaving())) return;
    event.preventDefault();
    event.returnValue = "";
  };
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const element = event.target as Element | null;
    const anchor = element?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
    const url = new URL(anchor.href, target.location.href);
    // Cross-document links use the browser's native beforeunload confirmation.
    if (url.origin !== target.location.origin || !changesPage(url)) return;
    if (!isSaving() && (!hasUnsavedChanges() || approvedClick)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    requestLeave(() => {
      if (!anchor.isConnected || anchor.href !== url.href) return;
      approvedClick = true;
      try { anchor.click(); }
      finally { target.setTimeout(() => { approvedClick = false; }, 0); }
    });
  };
  const popState = (event: PopStateEvent) => {
    if (!navigation && changesPage(target.location.href) && (hasUnsavedChanges() || isSaving())) {
      // Older browsers do not expose a pre-navigation event for traversals.
      const destination = target.location.href;
      event.stopImmediatePropagation();
      pushState.call(history, currentState, "", currentUrl);
      requestLeave(() => {
        writeHistory(pushState, event.state, "", destination);
        target.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      });
      return;
    }
    currentUrl = target.location.href;
    currentState = history.state;
  };
  const navigate = (event: Event) => {
    const traversal = event as Event & { navigationType?: string; destination?: { sameDocument?: boolean; key?: string } };
    if (traversal.navigationType !== "traverse" || !traversal.destination?.sameDocument || !event.cancelable) return;
    const key = traversal.destination.key;
    if (!isSaving() && (!hasUnsavedChanges() || (key && key === approvedTraversal))) return;
    event.preventDefault();
    if (!navigation || !key) return;
    requestLeave(() => {
      approvedTraversal = key;
      void navigation.traverseTo(key).finished.catch(() => {}).finally(() => {
        if (approvedTraversal === key) approvedTraversal = null;
      });
    });
  };
  target.addEventListener("beforeunload", beforeUnload);
  target.addEventListener("click", click, true);
  if (navigation) navigation.addEventListener("navigate", navigate);
  target.addEventListener("popstate", popState, true);
  return () => {
    disposed = true;
    target.removeEventListener("beforeunload", beforeUnload);
    target.removeEventListener("click", click, true);
    if (navigation) navigation.removeEventListener("navigate", navigate);
    target.removeEventListener("popstate", popState, true);
    if (history.pushState === guardedPush) history.pushState = pushState;
    if (history.replaceState === guardedReplace) history.replaceState = replaceState;
  };
}
