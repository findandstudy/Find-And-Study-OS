import type { ReactNode } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export function InboxFilterMenu({
  label, accessibleLabel, icon: Icon, indicator, testId, className, onOpenChange, children,
}: {
  label: string;
  accessibleLabel?: string;
  icon: LucideIcon;
  indicator?: ReactNode;
  testId: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        aria-label={accessibleLabel ? [accessibleLabel, label].join(" · ") : undefined}
        title={label}
        data-testid={testId}
        className={cn(
          "group flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-2.5 text-xs font-medium shadow-xs transition-colors",
          "hover:bg-muted/60 data-[state=open]:border-primary/50 data-[state=open]:bg-muted/60",
          className,
        )}
      >
        <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start">{label}</span>
        {indicator}
        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]:rotate-180" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        collisionPadding={12}
        className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-[var(--radix-dropdown-menu-trigger-width)] min-w-[min(13rem,var(--radix-dropdown-menu-content-available-width))] max-w-[var(--radix-dropdown-menu-content-available-width)] rounded-md p-1"
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function InboxFilterOption({
  label, icon: Icon, selected, onSelect, testId, children,
}: {
  label: string;
  icon: LucideIcon;
  selected: boolean;
  onSelect: () => void;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <DropdownMenuItem
      aria-label={label}
      aria-current={selected || undefined}
      onSelect={onSelect}
      textValue={label}
      data-testid={testId}
      className={cn("min-h-8 px-2 py-1.5 text-xs", selected && "bg-accent text-accent-foreground")}
    >
      <Icon aria-hidden="true" className="!size-3.5 text-muted-foreground" />
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <Check aria-hidden="true" className={cn("!size-3.5 text-primary", !selected && "invisible")} />
      {children}
    </DropdownMenuItem>
  );
}
