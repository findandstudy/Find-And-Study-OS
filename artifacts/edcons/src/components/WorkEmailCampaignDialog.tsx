import { useEffect, useMemo, useRef, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { Mail, Loader2 } from "lucide-react";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from "@/hooks/use-toast";
import type { CrmCampaignEntityType } from "./BulkMessageDialog";

type Selection =
  | { boardId: string; cards: { id: string; revision: number }[] }
  | { entityType: CrmCampaignEntityType; entityIds: number[] };
type Options = {
  templates: {
    id: number;
    name: string;
    version: number;
    subject: string;
    language: string;
  }[];
  accounts: {
    id: number;
    revision: number;
    displayName: string;
    fromEmail: string;
  }[];
  deliveryEnabled: boolean;
};
export function WorkEmailCampaignDialog({
  open,
  onOpenChange,
  selection,
  onBack,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  selection?: Selection;
  onBack: () => void;
  onCreated?: () => void;
}) {
  const { lang } = useUiLanguage();
  const { toast } = useToast();
  const tr = (en: string, tk?: string) => translateUi(lang, en, tk);
  const [options, setOptions] = useState<Options | null>(null),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [sender, setSender] = useState(""),
    [version, setVersion] = useState(""),
    [name, setName] = useState(""),
    [search, setSearch] = useState("");
  const [result, setResult] = useState<{
    summary: { total: number; queued: number; skipped: number };
    deliveryEnabled: boolean;
  } | null>(null);
  const key = useRef(crypto.randomUUID());
  const optionsUrl = selection && ("boardId" in selection
    ? `/api/work-pipelines/${selection.boardId}/email-campaign-options`
    : `/api/message-campaigns/email/options/${selection.entityType}`);
  const count = !selection ? 0 : "cards" in selection ? selection.cards.length : selection.entityIds.length;
  useEffect(() => {
    if (!open || !optionsUrl) return;
    let cancelled = false;
    key.current = crypto.randomUUID();
    setLoading(true);
    setOptions(null);
    setError("");
    setResult(null);
    setSender("");
    setVersion("");
    setName("");
    setSearch("");
    customFetch(optionsUrl)
      .then((x: any) => {
        if (!cancelled) setOptions(x);
      })
      .catch(() => {
        if (!cancelled)
          setError(
            tr(
              "Email options unavailable. Try again.",
              "E-posta seçenekleri alınamadı. Tekrar deneyin.",
            ),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, optionsUrl]);
  const filtered = useMemo(
    () =>
      options?.templates.filter((t) =>
        `${t.name} ${t.subject} ${t.language}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ) ?? [],
    [options, search],
  );
  const account = options?.accounts.find((s) => String(s.id) === sender);
  const chosen = options?.templates.find((t) => String(t.id) === version);
  const submit = async () => {
    if (!selection || !account || !chosen || busy || count < 1 || count > 200) return;
    setBusy(true);
    setError("");
    try {
      const x = (await customFetch(
        "boardId" in selection
          ? `/api/work-pipelines/${selection.boardId}/email-campaigns`
          : "/api/message-campaigns/email",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: key.current,
            name: name.trim() || undefined,
            ...("cards" in selection ? { cards: selection.cards } : selection),
            templateVersionId: chosen.id,
            senderAccountId: account.id,
            senderRevision: account.revision,
          }),
        },
      )) as any;
      setResult(x);
      onCreated?.();
    } catch (e: any) {
      const message =
        e?.message ||
        tr("Campaign could not be queued.", "Kampanya kuyruğa alınamadı.");
      setError(message);
      toast({
        title: tr("Email campaign failed", "E-posta kampanyası oluşturulamadı"),
        description: message,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) onOpenChange(v);
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Mail className="h-5 w-5" />
            {tr(
              "Send approved Email template",
              "Onaylı e-posta şablonu gönder",
            )}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "Only approved versions and verified senders can be used. Up to 200 selected records.",
              "Yalnız onaylı sürümler ve doğrulanmış göndericiler kullanılabilir. En fazla 200 seçili kayıt.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onBack} disabled={busy}>
            WhatsApp
          </Button>
          <Button size="sm" disabled>
            Email
          </Button>
        </div>
        {loading ? (
          <Loader2 className="animate-spin" />
        ) : result ? (
          <Alert>
            <AlertDescription>
              {tr("Queued", "Kuyrukta")}: {result.summary.queued} ·{" "}
              {tr("Skipped", "Atlanan")}: {result.summary.skipped} ·{" "}
              {tr("Total", "Toplam")}: {result.summary.total}
              <p>
                {result.deliveryEnabled
                  ? tr(
                      "Track delivery in Messages → Broadcast. Queued does not mean delivered.",
                      "Teslimatı Mesajlar → Broadcast üzerinden izleyin. Kuyrukta olması teslim edildiği anlamına gelmez.",
                    )
                  : tr(
                      "Delivery is disabled. No email has been sent; queued items expire after 24 hours.",
                      "Gönderim kapalı. E-posta gönderilmedi; kuyruktaki kayıtlar 24 saat sonra geçersiz olur.",
                    )}
              </p>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="space-y-3">
            {options && !options.deliveryEnabled && (
              <Alert>
                <AlertDescription>
                  {tr(
                    "Delivery is disabled in this environment. Queueing does not send an email.",
                    "Bu ortamda gönderim kapalı. Kuyruğa almak e-posta göndermez.",
                  )}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-1">
              <Label htmlFor="work-email-sender">
                {tr("Verified sender", "Doğrulanmış gönderici")}
              </Label>
              <select
                id="work-email-sender"
                className="h-10 w-full rounded-lg border bg-background px-3 text-sm"
                value={sender}
                onChange={(e) => setSender(e.target.value)}
              >
                <option value="">
                  {tr("Select sender", "Gönderici seçin")}
                </option>
                {options?.accounts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.displayName} · {s.fromEmail}
                  </option>
                ))}
              </select>
              {options && !options.accounts.length && (
                <p className="text-sm text-muted-foreground">
                  {tr(
                    "No verified Email sender available.",
                    "Doğrulanmış e-posta göndericisi yok.",
                  )}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="work-email-name">
                {tr("Campaign name (optional)", "Kampanya adı (isteğe bağlı)")}
              </Label>
              <Input
                id="work-email-name"
                value={name}
                maxLength={180}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <Input
              aria-label={tr(
                "Search Email templates",
                "E-posta şablonlarında ara",
              )}
              placeholder={tr(
                "Search Email templates",
                "E-posta şablonlarında ara",
              )}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="space-y-1">
              <Label htmlFor="work-email-version">
                {tr("Approved Email version", "Onaylı e-posta sürümü")}
              </Label>
              <select
                id="work-email-version"
                className="h-10 w-full rounded-lg border bg-background px-3 text-sm"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
              >
                <option value="">
                  {tr("Select approved version", "Onaylı sürüm seçin")}
                </option>
                {filtered.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · v{t.version} · {t.language}
                  </option>
                ))}
              </select>
              {options && !options.templates.length && (
                <p className="text-sm text-muted-foreground">
                  {tr(
                    "No approved Email version available.",
                    "Onaylı e-posta sürümü yok.",
                  )}
                </p>
              )}
              {chosen && (
                <p className="break-words text-sm text-muted-foreground">
                  {chosen.subject}
                </p>
              )}
            </div>
            <p className="text-sm">
              {tr("Selected records", "Seçili kayıtlar")}:{" "}
              {count}
            </p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {tr("Close", "Kapat")}
          </Button>
          {!result && (
            <Button
              disabled={
                loading ||
                busy ||
                !account ||
                !chosen ||
                count < 1 ||
                count > 200
              }
              onClick={submit}
            >
              {busy ? (
                <Loader2 className="animate-spin" />
              ) : (
                tr("Queue Email campaign", "E-posta kampanyasını kuyruğa al")
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
