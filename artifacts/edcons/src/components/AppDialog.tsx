import { useState } from "react";
import { ShieldAlert, CircleHelp } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DashboardDialogContext } from "@/components/ui/dashboard-dialog-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/hooks/use-i18n";
import { translateUi } from "@/lib/ui-localization";
import { cn } from "@/lib/utils";
import type { AppDialogRequest } from "./AppDialogsProvider";

export default function AppDialog({ request, onResolve }: {
  request: AppDialogRequest;
  onResolve: (value: string | null) => void;
}) {
  const { t, lang, isRTL } = useI18n();
  const [value, setValue] = useState("");
  const { destructive, actionLabel = t("common.confirm") } = request.options ?? {};
  const message = translateUi(lang, request.message);
  const dialogContext = { dir: isRTL ? "rtl" as const : "ltr" as const, closeLabel: t("common.close") };

  function restoreFocus(event: Event) {
    if (!request.trigger?.isConnected) return;
    event.preventDefault();
    request.trigger.focus();
  }

  return (
    <DashboardDialogContext.Provider value={dialogContext}>
      {request.kind === "input" ? (
        <Dialog open onOpenChange={(open) => { if (!open) onResolve(null); }}>
          <DialogContent aria-describedby={undefined} className="max-w-md" onCloseAutoFocus={restoreFocus}>
            <DialogTitle>{message}</DialogTitle>
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault();
              onResolve(value);
            }}>
              <Input aria-label={message} value={value} onChange={(event) => setValue(event.target.value)} />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onResolve(null)}>{t("common.cancel")}</Button>
                <Button type="submit" variant={destructive ? "destructive" : "default"}>{actionLabel}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : (
        <AlertDialog open onOpenChange={(open) => { if (!open) onResolve(null); }}>
          <AlertDialogContent className="max-w-md gap-5" onCloseAutoFocus={restoreFocus}>
            <div className="flex items-center gap-3">
              <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", destructive ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary")}>
                {destructive ? <ShieldAlert aria-hidden="true" className="size-5" /> : <CircleHelp aria-hidden="true" className="size-5" />}
              </span>
              <AlertDialogTitle className="min-w-0 break-words text-start leading-snug">{actionLabel}</AlertDialogTitle>
            </div>
            <AlertDialogDescription className="whitespace-pre-line break-words leading-relaxed">{message}</AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction
                className={cn(destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90")}
                onClick={(event) => { event.preventDefault(); onResolve(""); }}
              >
                {actionLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </DashboardDialogContext.Provider>
  );
}
