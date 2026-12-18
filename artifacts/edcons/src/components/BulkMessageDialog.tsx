import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { customFetch } from "@workspace/api-client-react";
import { AlertCircle, CheckCircle2, Loader2, MessageCircle, Send } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/hooks/use-i18n";
import { WorkEmailCampaignDialog } from "./WorkEmailCampaignDialog";

export type CrmCampaignEntityType = "lead" | "student" | "application" | "agent";
type CampaignEntityType = CrmCampaignEntityType | "work";

interface ApprovedTemplate {
  id: number;
  name: string;
  content?: string | null;
  language?: string | null;
  category?: string | null;
  externalTemplateName?: string | null;
  approvalStatus?: string | null;
}

interface CampaignResult {
  data?: { id?: number; name?: string };
  summary?: { total: number; queued: number; skipped: number };
}

interface WhatsAppAccount {
  provider?:string;
  id: number;
  displayName: string;
  isDefault: boolean;
  metadata?: { brandLabel?: string | null; brandColor?: string | null } | null;
}

interface BulkMessageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entityType: CampaignEntityType;
  entityIds: number[];
  workSelection?: { boardId: string; cards: { id: string; revision: number }[] };
  onCreated?: () => void;
}

type CampaignChannel = {
  id: string;
  label: string;
  form: "whatsapp-template" | "email-template" | "setup";
  deliveryEnabled: boolean;
};
type CampaignChannelNav = (busy: boolean) => ReactNode;

function unwrapTemplates(response: any): ApprovedTemplate[] {
  const rows = response?.data ?? response ?? [];
  return Array.isArray(rows) ? rows : [];
}

export function BulkMessageDialog(props: BulkMessageDialogProps) {
  const scope = props.entityType === "work" ? props.workSelection?.boardId : props.entityType;
  if (!props.open || !scope) return null;
  return <OpenBulkMessageDialog key={scope} {...props} />;
}

function OpenBulkMessageDialog(props: BulkMessageDialogProps) {
  const { lang } = useUiLanguage();
  const tr = (english: string, turkish: string) => translateUi(lang, english, turkish);
  const [requestId] = useState(() => crypto.randomUUID());
  const [channels, setChannels] = useState<CampaignChannel[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const boardId = props.workSelection?.boardId;
  const url = props.entityType === "work"
    ? `/api/work-pipelines/${boardId}/campaign-channels`
    : `/api/message-campaigns/channels/${props.entityType}`;

  useEffect(() => {
    const controller = new AbortController();
    void customFetch<{ channels: CampaignChannel[] }>(url, { signal: controller.signal })
      .then(({ channels: listed }) => {
        if (!controller.signal.aborted) {
          setChannels(listed.filter(channel =>
            channel.form === "whatsapp-template" || channel.form === "email-template" || channel.form === "setup"));
        }
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [url, attempt]);

  const active = channels?.find(channel => channel.id === selectedId) ?? channels?.[0];
  const renderChannels: CampaignChannelNav = (busy) => (
    <div className="flex flex-wrap gap-2" role="group" aria-label={tr("Message channel", "Mesaj kanalı")}>
      {channels?.map(channel => (
        <Button
          key={channel.id}
          size="sm"
          variant={channel.id === active?.id ? "default" : "outline"}
          aria-pressed={channel.id === active?.id}
          disabled={busy}
          onClick={() => setSelectedId(channel.id)}
        >
          {channel.label === "Email" ? tr("Email", "E-posta") : channel.label}
        </Button>
      ))}
    </div>
  );

  if (!active) {
    return (
      <Dialog open onOpenChange={props.onOpenChange}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{tr("Send Template", "Şablon Gönder")}</DialogTitle>
            <DialogDescription role={failed ? "alert" : "status"}>
              {failed
                ? tr("Could not load message channels.", "Mesaj kanalları yüklenemedi.")
                : channels
                  ? tr("No message channels are available.", "Kullanılabilir mesaj kanalı yok.")
                  : tr("Loading message channels…", "Mesaj kanalları yükleniyor…")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {failed && (
              <Button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>
                {tr("Retry", "Tekrar dene")}
              </Button>
            )}
            <Button variant="outline" onClick={() => props.onOpenChange(false)}>{tr("Close", "Kapat")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  if (active.form === "email-template") {
    const selection = props.entityType === "work"
      ? props.workSelection
      : { entityType: props.entityType, entityIds: props.entityIds };
    return (
      <WorkEmailCampaignDialog
        key={active.id}
        open
        onOpenChange={props.onOpenChange}
        selection={selection}
        requestId={requestId}
        renderChannels={renderChannels}
        onCreated={props.onCreated}
      />
    );
  }
  if (active.form === "setup") {
    return (
      <Dialog open onOpenChange={props.onOpenChange}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{active.label}</DialogTitle>
            <DialogDescription>
              {tr(
                "Bulk messaging is not available for this channel yet.",
                "Bu kanal için toplu mesaj gönderimi henüz kullanılamıyor.",
              )}
            </DialogDescription>
          </DialogHeader>
          {renderChannels(false)}
          <DialogFooter>
            <Button variant="outline" onClick={() => props.onOpenChange(false)}>{tr("Close", "Kapat")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <WhatsAppBulkMessageDialog
      key={active.id}
      {...props}
      requestId={requestId}
      deliveryEnabled={active.deliveryEnabled}
      renderChannels={renderChannels}
    />
  );
}

function WhatsAppBulkMessageDialog({
  open,
  onOpenChange,
  entityType,
  entityIds,
  workSelection,
  onCreated,
  requestId,
  deliveryEnabled,
  renderChannels,
}: BulkMessageDialogProps & { requestId: string; deliveryEnabled: boolean; renderChannels: CampaignChannelNav }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { toast } = useToast();
  const { t } = useI18n();
  const tx = (key: string, vars?: Record<string, string | number>) => t(`bulkMessageDialog.${key}`, vars);
  const [templates, setTemplates] = useState<ApprovedTemplate[]>([]);
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [firstApproval,setFirstApproval]=useState("");
  const [channelAccountId, setChannelAccountId] = useState<string>("");
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [campaignName, setCampaignName] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<CampaignResult | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setResult(null);
    void Promise.all([
      customFetch("/api/message-templates?channel=whatsapp&activeOnly=true&campaign=crm"),
      customFetch("/api/inbox/whatsapp-accounts?campaign=crm&includeDirect=1"),
    ])
      .then(([response, accountResponse]: any[]) => {
        if (cancelled) return;
        const approved = unwrapTemplates(response).filter((template) => (
          Boolean(template.externalTemplateName)
          && String(template.approvalStatus || "").toLowerCase() === "approved"
        ));
        setTemplates(approved);
        setTemplateId((current) => (
          current && approved.some((template) => template.id === current)
            ? current
            : null
        ));
        const accountRows = Array.isArray(accountResponse?.accounts) ? accountResponse.accounts : [];
        setAccounts(accountRows);
        setChannelAccountId((current) => accountRows.some((account: WhatsAppAccount) => String(account.id) === current)
          ? current
          : String(accountRows.find((account: WhatsAppAccount) => account.isDefault)?.id || accountRows[0]?.id || ""));
      })
      .catch((error: any) => {
        if (cancelled) return;
        setLoadError(error?.message || tx("loadFailed"));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open]);

  const firstScope=entityType==="work" && accounts.some(a=>String(a.id)===channelAccountId && a.provider==="direct")
    ? JSON.stringify([channelAccountId,templateId,workSelection]) : "";
  useEffect(()=>setFirstApproval(""),[open,firstScope]);
  const filteredTemplates = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const direct=accounts.find(a=>String(a.id)===channelAccountId)?.provider==="direct";
    const visible=templates.filter(t=>direct?t.name.startsWith("[Meta "+channelAccountId+"] "):!t.name.startsWith("[Meta "));
    if (!needle) return visible;
    return visible.filter((template) => (
      template.name.toLowerCase().includes(needle)
      || String(template.externalTemplateName || "").toLowerCase().includes(needle)
      || String(template.content || "").toLowerCase().includes(needle)
    ));
  }, [query, templates,accounts,channelAccountId]);

  const selectedTemplate = templates.find((template) => template.id === templateId) || null;
  const uniqueEntityIds = useMemo(() => [...new Set(entityIds)], [entityIds]);

  const close = () => {
    if (sending) return;
    onOpenChange(false);
    setQuery("");
    setCampaignName("");
    setResult(null);
  };

  const recipientCount = entityType === "work" ? workSelection?.cards.length ?? 0 : uniqueEntityIds.length;
  const createCampaign = async () => {
    if (!templateId || !channelAccountId || recipientCount === 0 || sending || loading || loadError) return;
    setSending(true);
    try {
      const response = await customFetch(entityType === "work" && workSelection ? `/api/work-pipelines/${workSelection.boardId}/message-campaigns` : "/api/message-campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: campaignName.trim() || undefined,
          requestId,
          ...(firstScope && firstApproval===firstScope?{allowFirstContact:true}:{}),
          ...(entityType === "work" ? { cards: workSelection?.cards } : { entityType, entityIds: uniqueEntityIds }),
          templateId,
          channelAccountId: Number(channelAccountId),
          ...(accounts.find(a=>String(a.id)===channelAccountId)?.provider==="direct"?{provider:"direct"}:{}),
        }),
      }) as CampaignResult;
      setResult(response);
      const summary = response.summary;
      toast({
        title: tx("queuedToast", { count: summary?.queued ?? 0 }),
        description: summary?.skipped
          ? tx("skippedToast", { count: summary.skipped })
          : deliveryEnabled
            ? tx("workerNotice")
            : translateUi(uiLanguage, "Delivery is disabled. No WhatsApp message has been sent.", "Gönderim kapalı. WhatsApp mesajı gönderilmedi."),
      });
      onCreated?.();
    } catch (error: any) {
      toast({
        title: tx("createFailed"),
        description: error?.message || tx("notQueued"),
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) onOpenChange(true); else close(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-emerald-600" />
            {tx("title")}
          </DialogTitle>
          <DialogDescription>
            {tx("description", { count: recipientCount, entity: entityType === "work" ? translateUi(uiLanguage,"records","kayıt") : entityType === "agent" ? translateUi(uiLanguage,"agents","acente") : t(`bulkMessageDialog.entities.${entityType}`) })}
          </DialogDescription>
        </DialogHeader>

        {renderChannels(sending)}

        {result ? (
          <div className="space-y-4 py-2">
            <Alert className="border-emerald-200 bg-emerald-50 text-emerald-950">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <AlertTitle>{tx("campaignQueued")}</AlertTitle>
              <AlertDescription>
                {tx("summary", { queued: result.summary?.queued ?? 0, skipped: result.summary?.skipped ?? 0, total: result.summary?.total ?? recipientCount })}
              </AlertDescription>
            </Alert>
            <p className="text-sm text-muted-foreground">
              {tx("historyNotice")}
            </p>
          </div>
        ) : (
          <div className="space-y-4 py-2">
            {!deliveryEnabled && (
              <Alert>
                <AlertDescription>
                  {translateUi(uiLanguage, "Delivery is disabled in this environment.", "Bu ortamda gönderim kapalı.")}
                </AlertDescription>
              </Alert>
            )}
            <Alert>
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>{tx("selectedSenderTitle")}</AlertTitle>
              <AlertDescription>
                {tx("selectedSenderHelp")}
              </AlertDescription>
            </Alert>

            <div className="space-y-2">
              <Label>{tx("senderLine")}</Label>
              <Select value={channelAccountId} onValueChange={id=>{setChannelAccountId(id);setTemplateId(null)}}>
                <SelectTrigger><SelectValue placeholder={tx("selectSenderLine")} /></SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={String(account.id)}>
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: account.metadata?.brandColor || "#143591" }} />
                        {account.provider==="direct"?"Meta · ":"Zernio · "}{account.metadata?.brandLabel || account.displayName}{account.isDefault ? ` · ${tx("systemDefault")}` : ""}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {firstScope && templateId && <label className="flex items-start gap-2 text-xs">
                <input type="checkbox" disabled={sending} checked={firstApproval===firstScope}
                  onChange={e=>setFirstApproval(e.target.checked?firstScope:"")}/>
                {document.documentElement.lang.startsWith("tr")
                  ?"Sohbeti olmayan kartlar için ilk WhatsApp mesajına izin veriyorum. Alıcıların iletişim iznini kontrol ettim."
                  :"Include cards without a conversation. I have checked recipient consent for the first WhatsApp message."}
              </label>}
            </div>

            <div className="space-y-2">
              <Label htmlFor="campaign-name">{tx("campaignName")}</Label>
              <Input
                id="campaign-name"
                value={campaignName}
                onChange={(event) => setCampaignName(event.target.value)}
                placeholder={translateUi(uiLanguage, "{value0} · {value1} selected", undefined, { value0: String(selectedTemplate?.externalTemplateName || "WhatsApp campaign"), value1: String(recipientCount) })}
                maxLength={180}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="template-search">{tx("approvedTemplate")}</Label>
              <Input
                id="template-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tx("searchTemplates")}
              />
              <div className="rounded-xl border">
                {loading ? (
                  <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {tx("loadingTemplates")}
                  </div>
                ) : loadError ? (
                  <div className="p-4 text-sm text-destructive">{loadError}</div>
                ) : filteredTemplates.length === 0 ? (
                  <div className="p-4 text-sm text-muted-foreground">{tx("noTemplate")}</div>
                ) : (
                  <ScrollArea className="h-56">
                    <div className="divide-y">
                      {filteredTemplates.map((template) => {
                        const selected = template.id === templateId;
                        return (
                          <button
                            type="button"
                            key={template.id}
                            onClick={() => setTemplateId(template.id)}
                            className={`w-full p-3 text-left transition-colors ${selected ? "bg-primary/10 ring-1 ring-inset ring-primary" : "hover:bg-muted/50"}`}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <span className="truncate text-sm font-semibold">
                                {template.externalTemplateName || template.name}
                              </span>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Badge variant="outline" className="text-[10px]">{template.language || "EN"}</Badge>
                                <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">{tx("approved")}</Badge>
                              </div>
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{template.content || tx("noPreview")}</p>
                          </button>
                        );
                      })}
                    </div>
                  </ScrollArea>
                )}
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={sending}>
            {result ? tx("close") : tx("cancel")}
          </Button>
          {!result && (
            <Button onClick={createCampaign} disabled={!templateId || !channelAccountId || recipientCount === 0 || sending || loading || !!loadError}>
              {sending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              {tx("queueRecipients", { count: recipientCount })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
