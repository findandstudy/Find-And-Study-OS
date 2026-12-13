import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";

const AppDialog = lazy(() => import("./AppDialog"));

interface DialogOptions {
  actionLabel?: string;
  destructive?: boolean;
}

export interface AppDialogRequest {
  id: number;
  kind: "confirm" | "input";
  message: string;
  options?: DialogOptions;
  route: string;
  trigger: HTMLElement | null;
  resolve: (value: string | null) => void;
}

interface AppDialogs {
  confirmAction: (message: string, options?: DialogOptions) => Promise<boolean>;
  requestText: (label: string, options?: DialogOptions) => Promise<string | null>;
}

const DialogsContext = createContext<AppDialogs | null>(null);

export function useAppDialogs() {
  const dialogs = useContext(DialogsContext);
  if (!dialogs) throw new Error("AppDialogsProvider is missing");
  return dialogs;
}

export function AppDialogsProvider({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const search = useSearch();
  const route = location + "?" + search;
  const routeRef = useRef(route);
  routeRef.current = route;
  const nextRequestId = useRef(0);
  const pending = useRef<AppDialogRequest | null>(null);
  const [request, setRequest] = useState<AppDialogRequest | null>(null);

  const settle = useCallback((expected: AppDialogRequest, value: string | null) => {
    if (pending.current !== expected) return;
    pending.current = null;
    setRequest(null);
    expected.resolve(expected.route === routeRef.current ? value : null);
  }, []);

  const open = useCallback((kind: AppDialogRequest["kind"], message: string, options?: DialogOptions) =>
    new Promise<string | null>(resolve => {
      if (pending.current) {
        resolve(null);
        return;
      }
      const dialog: AppDialogRequest = {
        id: ++nextRequestId.current,
        kind, message, options, resolve, route: routeRef.current,
        trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      };
      pending.current = dialog;
      setRequest(dialog);
    }), []);

  const dialogs = useMemo<AppDialogs>(() => ({
    confirmAction: async (message, options) => (await open("confirm", message, options)) !== null,
    requestText: (label, options) => open("input", label, options),
  }), [open]);

  useEffect(() => {
    const dialog = pending.current;
    if (dialog && dialog.route !== route) settle(dialog, null);
  }, [route, settle]);

  useEffect(() => () => {
    pending.current?.resolve(null);
    pending.current = null;
  }, []);

  return (
    <DialogsContext.Provider value={dialogs}>
      {children}
      {request && (
        <Suspense fallback={null}>
          <AppDialog key={request.id} request={request} onResolve={(value) => settle(request, value)} />
        </Suspense>
      )}
    </DialogsContext.Provider>
  );
}
