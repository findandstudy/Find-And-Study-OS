import { forwardRef } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const toneStyles = {
  neutral: "border-input bg-background text-foreground/80 hover:bg-secondary hover:text-foreground data-[state=open]:bg-secondary aria-pressed:border-primary/20 aria-pressed:bg-primary/10 aria-pressed:text-primary",
  primary: "",
  danger: "border-destructive/20 bg-destructive/10 text-destructive hover:bg-destructive/15",
};

type InboxActionButtonProps = Omit<ButtonProps, "variant" | "size"> & {
  tone?: keyof typeof toneStyles;
  size?: "sm" | "icon";
};

export const InboxActionButton = forwardRef<HTMLButtonElement, InboxActionButtonProps>(
  ({ tone = "neutral", size = "sm", type = "button", className, ...props }, ref) => (
    <Button
      ref={ref}
      type={type}
      size={size}
      variant={tone === "primary" ? "default" : "ghost"}
      className={cn(
        "h-8 min-w-8 shrink-0 gap-1.5 rounded-lg text-xs focus-visible:ring-0 [&_svg]:size-3.5",
        size === "icon" ? "w-8" : "px-2.5",
        toneStyles[tone],
        "disabled:border-input disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100",
        className,
      )}
      {...props}
    />
  ),
);
InboxActionButton.displayName = "InboxActionButton";
