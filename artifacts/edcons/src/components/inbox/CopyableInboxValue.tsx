import { Copy } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { translateUi } from "@/lib/ui-localization";

export function CopyableInboxValue({
  label,
  value,
}: {
  label: string;
  value?: string | null;
}) {
  const { lang, t } = useI18n();
  const { toast } = useToast();
  const text = value?.trim();
  if (!text) return <span className="text-muted-foreground">—</span>;

  const copyLabel = [t("common.copy"), label].join(" · ");

  async function copy() {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const input = document.createElement("textarea");
        input.value = text;
        input.readOnly = true;
        input.tabIndex = -1;
        input.style.position = "fixed";
        input.style.opacity = "0";
        const previousFocus = document.activeElement;
        (previousFocus?.closest('[role="dialog"]') ?? document.body).appendChild(input);
        try {
          input.select();
          if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
        } finally {
          input.remove();
          if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
        }
      }
      toast({ title: t("common.copied"), description: label });
    } catch {
      toast({ title: translateUi(lang, "Could not copy"), variant: "destructive" });
    }
  }

  return (
    <button
      type="button"
      aria-label={[copyLabel, text].join(" · ")}
      title={copyLabel}
      className="group inline-flex min-w-0 max-w-full items-start gap-1.5 rounded-md py-0.5 pe-1 text-start hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => void copy()}
    >
      <span className="min-w-0 whitespace-normal break-words">{text}</span>
      <Copy aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
    </button>
  );
}
