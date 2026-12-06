import { useRef, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export function TableRowActions({ recordLabel, disabled, children }: {
  recordLabel?: string | null;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { t, isRTL } = useI18n();
  const label = t("common.actions");
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <DropdownMenu dir={isRTL ? "rtl" : "ltr"} modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 rounded-md text-muted-foreground hover:text-foreground"
          aria-label={recordLabel ? label + " · " + recordLabel : label}
          title={label}
          disabled={disabled}
          onClick={event => event.stopPropagation()}
        >
          <MoreHorizontal aria-hidden="true" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52 max-w-[calc(100vw-1rem)] data-[state=closed]:!animate-none [&_[role=menuitem]>svg]:!m-0"
        onClick={event => event.stopPropagation()}
        onInteractOutside={event => {
          // The trigger already handles toggling its own menu.
          if (event.target instanceof Node && trigger.current?.contains(event.target)) {
            event.preventDefault();
          }
        }}
        onCloseAutoFocus={event => {
          // A row action can hand focus to a dialog in the same update.
          if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) {
            event.preventDefault();
          }
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
