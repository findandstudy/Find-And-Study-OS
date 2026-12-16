import {Zone,Pager,currentZone,resolveSchedule} from "./SocialCalendar";
import {SocialSpend} from "./SocialSpend";
import {spendAmount} from "./SocialOutcomes";
import { SocialPreview, type PreviewData } from "./SocialPreview";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  Plus,
  Square,
  WalletCards,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

type AdvertisingGate = {
  enabled: boolean;
  workerEnabled: boolean;
  connectivityEnabled: boolean;
  providerAdvertisingEnabled: boolean;
  allowedProviders: string[];
  maximumCampaignBudgetMinor: number | null;
  reason: string | null;
};

type AdCampaign = PreviewData & {
  variants:Array<{channel:string;text:string}>|null;tracked_destination:string|null;
  requested_daily_budget_minor:string|null;requested_lifetime_budget_minor:string|null;
  can_reconcile:boolean;reported_minor:string|null;time_zone:string|null;approved_plan_sha256:string|null;
  creative_title:string; operation_error:string|null;next_attempt_at:string|null;
  id: string;
  account_id: string;
  brief_id: string;
  account_name: string;
  provider: string;
  name: string;
  objective: string;
  destination_url: string;
  country_codes: string[];
  language_codes: string[];
  age_min: number;
  age_max: number;
  currency_code: string;
  current_daily_budget_minor: string | number;
  current_lifetime_budget_minor: string | number;
  starts_at: string;
  ends_at: string;
  status: string;
  last_error_code: string | null;
  created_by_legacy_user_id: number;
  approved_by_legacy_user_id: number | null;
  latest_operation_id: string;
  latest_operation_type: string;
  latest_operation_status: string;
  latest_operation_creator: number;
  created_at: string;
  updated_at: string;
};

type SocialAccountOption = {
  id: string;
  provider: string;
  display_name: string;
  account_kind: string;
  currency_code: string | null;
  status: string;
};

type SocialBriefOption = {
  id: string;
  title: string;
  content_kind: string;
  status: string;
};

function requestKey(prefix: string): string {
  return `${prefix}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

function formattedDate(value:string,zone:string|null){
  return new Date(value).toLocaleString(undefined,{timeZone:zone??"UTC"});
}
function money(minor:string|number,currency:string){return spendAmount(currency,String(minor))}
function tone(status: string): string {
  if (["ACTIVE", "APPLIED"].includes(status))
    return "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300";
  if (["FAILED", "DEAD_LETTER", "REJECTED"].includes(status))
    return "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300";
  if (["PENDING_APPROVAL", "APPROVED", "PROVISIONING"].includes(status))
    return "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300";
  return "bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-300";
}

export default function SocialAdvertisingPanel({
  scope,
  tr,
  canManage,
  canApprove,
  userId,
  accounts,
  briefs,
}: {
  scope:string;
  tr: boolean;
  canManage: boolean;
  canApprove: boolean;
  userId: number;
  accounts: SocialAccountOption[];
  briefs: SocialBriefOption[];
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [page,setPage]=useState(0),[zone,setZone]=useState(currentZone);
  const [createOpen, setCreateOpen] = useState(false);
  const [budgetCampaign, setBudgetCampaign] = useState<AdCampaign | null>(null);
  const [rejectOperation, setRejectOperation] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [form, setForm] = useState({
    accountId: "",
    briefId: "",
    name: "",
    objective: "LEADS",
    destinationUrl: "https://findandstudy.com/",
    countryCodes: "TR",
    languageCodes: "tr",
    ageMin: 18,
    ageMax: 45,
    dailyBudgetMinor: 1000,
    lifetimeBudgetMinor: 10000,
    startsAt: "",
    endsAt: "",
  });
  const [budgetForm, setBudgetForm] = useState({
    dailyBudgetMinor: 1000,
    lifetimeBudgetMinor: 10000,
  });

  const eligibleAccounts = useMemo(
    () =>
      accounts.filter(
        (account) =>
          account.account_kind === "AD_ACCOUNT" &&
          account.status === "VERIFIED" &&
          account.currency_code,
      ),
    [accounts],
  );
  const eligibleBriefs = useMemo(
    () =>
      briefs.filter(
        (brief) =>
          brief.content_kind === "AD_CREATIVE" && brief.status === "APPROVED",
      ),
    [briefs],
  );
  const campaigns = useQuery<{
    data: AdCampaign[];more:boolean;
    advertisingGate: AdvertisingGate;
  }>({
    queryKey: ["social-operations", "ad-campaigns", scope,page],
    enabled: !!scope && userId>0,
    queryFn: () => customFetch("/api/social/ad-campaigns?limit=50&offset="+page*50),
    retry: false,
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "ad-campaigns"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "overview"],
      }),
    ]);
  };

  const createCampaign = useMutation({
    mutationFn: () =>
      customFetch("/api/social/ad-campaigns", {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-ad-create"),
          accountId: form.accountId,
          briefId: form.briefId,
          name: form.name,
          objective: form.objective,
          destinationUrl: form.destinationUrl,
          countryCodes: form.countryCodes
            .split(",")
            .map((value) => value.trim().toUpperCase())
            .filter(Boolean),
          languageCodes: form.languageCodes
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
          ageMin: Number(form.ageMin),
          ageMax: Number(form.ageMax),
          currencyCode:
            eligibleAccounts.find((account) => account.id === form.accountId)
              ?.currency_code ?? "",
          dailyBudgetMinor: Number(form.dailyBudgetMinor),
          lifetimeBudgetMinor: Number(form.lifetimeBudgetMinor),
          timeZone:zone,startsAt: resolveSchedule(form.startsAt,zone),
          endsAt: resolveSchedule(form.endsAt,zone),
          maxAttempts: 5,
        }),
      }),
    onSuccess: async () => {
      setCreateOpen(false);
      await invalidate();
      toast({
        title: tr ? translateUi(uiLanguage, "Kampanya onaya gönderildi") : translateUi(uiLanguage, "Campaign sent for approval"),
        description: tr
          ? translateUi(uiLanguage, "İlk çalıştırma kampanyayı PAUSED olarak oluşturur; harcama için ayrıca RESUME onayı gerekir.")
          : translateUi(uiLanguage, "The first execution creates the campaign PAUSED; spending requires a separate RESUME approval."),
      });
    },
    onError: (error) =>
      toast({
        variant: "destructive",
        title: tr ? translateUi(uiLanguage, "Kampanya oluşturulamadı") : translateUi(uiLanguage, "Campaign could not be created"),
        description: error instanceof Error ? error.message : undefined,
      }),
  });

  const createAction = useMutation({
    mutationFn: ({
      campaignId,
      action,
      dailyBudgetMinor,
      lifetimeBudgetMinor,
    }: {
      campaignId: string;
      action: "PAUSE" | "RESUME" | "UPDATE_BUDGET" | "END";
      dailyBudgetMinor?: number;
      lifetimeBudgetMinor?: number;
    }) =>
      customFetch(`/api/social/ad-campaigns/${campaignId}/actions`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey(`social-ad-${action.toLowerCase()}`),
          action,
          dailyBudgetMinor,
          lifetimeBudgetMinor,
          maxAttempts: 5,
        }),
      }),
    onSuccess: async () => {
      setBudgetCampaign(null);
      await invalidate();
      toast({
        title: tr ? translateUi(uiLanguage, "İşlem onaya gönderildi") : translateUi(uiLanguage, "Operation sent for approval"),
      });
    },
    onError: (error) =>
      toast({
        variant: "destructive",
        title: tr ? translateUi(uiLanguage, "İşlem oluşturulamadı") : translateUi(uiLanguage, "Operation could not be created"),
        description: error instanceof Error ? error.message : undefined,
      }),
  });

  const review = useMutation({
    mutationFn: ({
      operationId,
      decision,
      reason,
    }: {
      operationId: string;
      decision: "APPROVE" | "REJECT";
      reason?: string;
    }) =>
      customFetch(`/api/social/ad-operations/${operationId}/review`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-ad-review"),
          decision,
          reason,
        }),
      }),
    onSuccess: async () => {
      setRejectOperation(null);
      setRejectionReason("");
      await invalidate();
      toast({ title: tr ? translateUi(uiLanguage, "Karar kaydedildi") : translateUi(uiLanguage, "Decision recorded") });
    },
    onError: (error) =>
      toast({
        variant: "destructive",
        title: tr ? translateUi(uiLanguage, "Karar kaydedilemedi") : translateUi(uiLanguage, "Decision could not be recorded"),
        description: error instanceof Error ? error.message : undefined,
      }),
  });

  const gate = campaigns.data?.advertisingGate;
  const selectedAccount = eligibleAccounts.find(
    (account) => account.id === form.accountId,
  );
  const maximumBudget = gate?.maximumCampaignBudgetMinor ?? 0;

  return (
    <div className="space-y-4">
      <Pager tr={tr} set={setPage} page={page} more={campaigns.data?.more}/>
      <p role="status" className="rounded-lg border bg-muted/40 p-3 text-sm">{translateUi(uiLanguage, "Creative delivery is unavailable. Campaigns, ad sets and ads are planned as paused. Resuming requires separate approval.", "Kreatif teslimi kapalı. Yeni kampanya, reklam seti ve reklam duraklatılmış olarak planlanır. Harcama için ayrıca etkinleştirme onayı gerekir.")}</p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            {tr ? translateUi(uiLanguage, "Reklam Kontrol Merkezi") : translateUi(uiLanguage, "Advertising Control Center")}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {tr
              ? translateUi(uiLanguage, "Kampanya oluşturma, bütçe değişikliği, durdurma ve yeniden başlatma işlemlerini iki aşamalı onay ve sağlayıcı makbuzuyla yönetir.")
              : translateUi(uiLanguage, "Manages campaign creation, budget changes, pause and resume with two-person approval and provider receipts.")}
          </p>
        </div>
        <Button
          onClick={() => {
            setForm((current) => ({
              ...current,
              accountId: current.accountId || eligibleAccounts[0]?.id || "",
              briefId: current.briefId || eligibleBriefs[0]?.id || "",
            }));
            setCreateOpen(true);
          }}
          disabled={
            !canManage ||
            eligibleAccounts.length === 0 ||
            eligibleBriefs.length === 0
          }
        >
          <Plus className="mr-2 size-4" />
          {tr ? translateUi(uiLanguage, "Yeni reklam kampanyası") : translateUi(uiLanguage, "New ad campaign")}
        </Button>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
        <WalletCards className="mt-0.5 size-4 shrink-0" />
        <span>
          {gate?.enabled
            ? tr
              ? translateUi(uiLanguage, "Durdurma ve sonlandırma açık. Kampanya başına hard üst sınır {value0} minor unit.", undefined, { value0: String(maximumBudget) })
              : translateUi(uiLanguage, "Pause and end are available. Hard per-campaign cap: {value0} minor units.", undefined, { value0: String(maximumBudget) })
            : tr
              ? translateUi(uiLanguage, "Dış reklam işlemleri kapalı ({value0}). Plan ve onay kayıtları oluşturulabilir; provider çağrısı yapılmaz.", undefined, { value0: String(gate?.reason ?? "SOCIAL_AD_WORKER_DISABLED") })
              : translateUi(uiLanguage, "External ad execution is disabled ({value0}). Plans and approvals can be recorded without provider calls.", undefined, { value0: String(gate?.reason ?? "SOCIAL_AD_WORKER_DISABLED") })}
        </span>
      </div>

      {(eligibleAccounts.length === 0 || eligibleBriefs.length === 0) && (
        <Card className="border-amber-300 dark:border-amber-900">
          <CardContent className="flex items-start gap-3 p-4">
            <AlertTriangle className="mt-0.5 size-5 text-amber-600" />
            <p className="text-sm">
              {tr
                ? translateUi(uiLanguage, "Kampanya için VERIFIED bir AD_ACCOUNT ve onaylanmış AD_CREATIVE brief gerekir.")
                : translateUi(uiLanguage, "Campaigns require a VERIFIED AD_ACCOUNT and an approved AD_CREATIVE brief.")}
            </p>
          </CardContent>
        </Card>
      )}

      {campaigns.isLoading ? (
        <div role="status" className="p-6">{translateUi(uiLanguage, "Loading campaigns…", "Kampanyalar yükleniyor…")}</div>
      ) : campaigns.isError ? (
        <Card>
          <CardContent className="p-5 text-sm text-destructive">
            {tr
              ? translateUi(uiLanguage, "Reklam kampanyaları yüklenemedi.")
              : translateUi(uiLanguage, "Ad campaigns could not be loaded.")}
             <Button variant="link" onClick={()=>void campaigns.refetch()}>{translateUi(uiLanguage, "Retry", "Tekrar dene")}</Button>
          </CardContent>
        </Card>
      ) : (campaigns.data?.data ?? []).length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            {tr ? translateUi(uiLanguage, "Henüz reklam kampanyası yok.") : translateUi(uiLanguage, "No ad campaigns yet.")}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {(campaigns.data?.data ?? []).map((campaign) => {
            const pendingReview =
              campaign.latest_operation_status === "PENDING_APPROVAL";
            const canReview =
              canApprove &&
              pendingReview &&
              campaign.latest_operation_creator !== userId;
            return (
              <Card key={campaign.id}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-base">
                        {campaign.name}
                      </CardTitle>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {campaign.provider} · {campaign.account_name} ·{" "}
                        {campaign.objective}
                      </p>
                    </div>
                    <Badge className={tone(campaign.status)}>
                      {campaign.status}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                    {campaign.variants?.map(v=><div key={v.channel} className="space-y-1 rounded-lg border p-3">
                    <div className="text-xs font-medium text-muted-foreground">{campaign.name} → {translateUi(uiLanguage, "Ad set", "Reklam seti")} · {v.channel} → {translateUi(uiLanguage, "Ad", "Reklam")} · PAUSED</div>
                    <p className="break-words whitespace-pre-wrap">{v.text}</p>
                  </div>)}
                  {campaign.can_reconcile&&<SocialSpend tr={tr} scope={scope} id={campaign.id} currency={campaign.currency_code} userId={userId}
                    canManage={canManage} canApprove={canApprove} reported={campaign.reported_minor}/>}
                  {campaign.latest_operation_type==="UPDATE_BUDGET"&&pendingReview&&<div className="rounded-lg border p-3 text-sm">
                    {translateUi(uiLanguage, "Proposed daily and lifetime caps", "Önerilen günlük ve toplam sınır")} · {money(campaign.requested_daily_budget_minor!,campaign.currency_code)} / {money(campaign.requested_lifetime_budget_minor!,campaign.currency_code)}
                  </div>}
                  <SocialPreview item={campaign} label={campaign.creative_title+" · "+campaign.account_name} when={campaign.starts_at} open={pendingReview} tr={tr}/>
                    <div className="break-all text-xs">{campaign.tracked_destination??campaign.destination_url} · {campaign.language_codes?.join(", ")} · {campaign.age_min}–{campaign.age_max}</div>
                  <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 p-3">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {tr ? translateUi(uiLanguage, "Günlük") : translateUi(uiLanguage, "Daily")}
                      </p>
                      <p className="font-medium">
                        {money(
                          campaign.current_daily_budget_minor,
                          campaign.currency_code,
                        )}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {tr ? translateUi(uiLanguage, "Toplam sınır") : translateUi(uiLanguage, "Lifetime cap")}
                      </p>
                      <p className="font-medium">
                        {money(
                          campaign.current_lifetime_budget_minor,
                          campaign.currency_code,
                        )}
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {campaign.country_codes.join(", ")} · {campaign.age_min}–
                    {campaign.age_max} · {formattedDate(campaign.starts_at,campaign.time_zone)} →{" "}
                    {formattedDate(campaign.ends_at,campaign.time_zone)} · {campaign.time_zone??"UTC"}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {campaign.latest_operation_type}:{" "}
                      {campaign.latest_operation_status}
                    </Badge>
                    {canReview && (
                      <>
                        <Button
                          size="sm"
                          onClick={() =>
                            review.mutate({
                              operationId: campaign.latest_operation_id,
                              decision: "APPROVE",
                            })
                          }
                          disabled={review.isPending}
                        >
                          <CheckCircle2 className="mr-1 size-3.5" />
                          {tr ? translateUi(uiLanguage, "Onayla") : translateUi(uiLanguage, "Approve")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setRejectOperation(campaign.latest_operation_id)
                          }
                        >
                          {tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}
                        </Button>
                      </>
                    )}
                    {!pendingReview &&
                      canManage &&
                      campaign.status === "ACTIVE" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            createAction.mutate({
                              campaignId: campaign.id,
                              action: "PAUSE",
                            })
                          }
                        >
                          <Pause className="mr-1 size-3.5" />{" "}
                          {tr ? translateUi(uiLanguage, "Durdur") : translateUi(uiLanguage, "Pause")}
                        </Button>
                      )}
                    {!pendingReview &&
                      canManage &&
                      campaign.status === "PAUSED" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            createAction.mutate({
                              campaignId: campaign.id,
                              action: "RESUME",
                            })
                          }
                        >
                          <Play className="mr-1 size-3.5" />{" "}
                          {tr ? translateUi(uiLanguage, "Başlat") : translateUi(uiLanguage, "Resume")}
                        </Button>
                      )}
                    {!pendingReview &&
                      canManage &&
                      ["ACTIVE", "PAUSED"].includes(campaign.status) && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setBudgetForm({
                                dailyBudgetMinor: Number(
                                  campaign.current_daily_budget_minor,
                                ),
                                lifetimeBudgetMinor: Number(
                                  campaign.current_lifetime_budget_minor,
                                ),
                              });
                              setBudgetCampaign(campaign);
                            }}
                          >
                            <WalletCards className="mr-1 size-3.5" />{" "}
                            {tr ? translateUi(uiLanguage, "Bütçe") : translateUi(uiLanguage, "Budget")}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              createAction.mutate({
                                campaignId: campaign.id,
                                action: "END",
                              })
                            }
                          >
                            <Square className="mr-1 size-3.5" />{" "}
                            {tr ? translateUi(uiLanguage, "Sonlandır") : translateUi(uiLanguage, "End")}
                          </Button>
                        </>
                      )}
                  </div>
                  {campaign.operation_error&&<p role="status" className="text-amber-700 [overflow-wrap:anywhere]">{campaign.operation_error} {campaign.next_attempt_at&&new Date(campaign.next_attempt_at).toISOString()}</p>}
                  {campaign.last_error_code && (
                    <p className="text-xs text-destructive">
                      {campaign.last_error_code}
                    </p>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "Reklam kampanyası oluştur") : translateUi(uiLanguage, "Create ad campaign")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2 sm:grid-cols-2">
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Reklam hesabı") : translateUi(uiLanguage, "Ad account")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={form.accountId}
                onChange={(event) =>
                  setForm({ ...form, accountId: event.target.value })
                }
              >
                <option value="">—</option>
                {eligibleAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.display_name} ({account.currency_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>{translateUi(uiLanguage, "AD_CREATIVE")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={form.briefId}
                onChange={(event) =>
                  setForm({ ...form, briefId: event.target.value })
                }
              >
                <option value="">—</option>
                {eligibleBriefs.map((brief) => (
                  <option key={brief.id} value={brief.id}>
                    {brief.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Kampanya adı") : translateUi(uiLanguage, "Campaign name")}</Label>
              <Input
                className="mt-1"
                value={form.name}
                onChange={(event) =>
                  setForm({ ...form, name: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Amaç") : translateUi(uiLanguage, "Objective")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={form.objective}
                onChange={(event) =>
                  setForm({ ...form, objective: event.target.value })
                }
              >
                {[
                  "AWARENESS",
                  "TRAFFIC",
                  "LEADS",
                  "CONVERSIONS",
                  "VIDEO_VIEWS",
                ].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <Label>{tr ? translateUi(uiLanguage, "Hedef bağlantı") : translateUi(uiLanguage, "Destination URL")}</Label>
              <Input
                className="mt-1"
                type="url"
                value={form.destinationUrl}
                onChange={(event) =>
                  setForm({ ...form, destinationUrl: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Ülkeler") : translateUi(uiLanguage, "Countries")}</Label>
              <Input
                className="mt-1"
                value={form.countryCodes}
                onChange={(event) =>
                  setForm({ ...form, countryCodes: event.target.value })
                }
                placeholder={translateUi(uiLanguage, "TR, DE")}
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Diller") : translateUi(uiLanguage, "Languages")}</Label>
              <Input
                className="mt-1"
                value={form.languageCodes}
                onChange={(event) =>
                  setForm({ ...form, languageCodes: event.target.value })
                }
                placeholder={translateUi(uiLanguage, "tr, en")}
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Minimum yaş") : translateUi(uiLanguage, "Minimum age")}</Label>
              <Input
                className="mt-1"
                type="number"
                min={18}
                max={65}
                value={form.ageMin}
                onChange={(event) =>
                  setForm({ ...form, ageMin: Number(event.target.value) })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Maksimum yaş") : translateUi(uiLanguage, "Maximum age")}</Label>
              <Input
                className="mt-1"
                type="number"
                min={18}
                max={65}
                value={form.ageMax}
                onChange={(event) =>
                  setForm({ ...form, ageMax: Number(event.target.value) })
                }
              />
            </div>
            <div>
              <Label>
                {tr ? translateUi(uiLanguage, "Günlük bütçe (minor unit)") : translateUi(uiLanguage, "Daily budget (minor unit)")}
              </Label>
              <Input
                className="mt-1"
                type="number"
                min={1}
                value={form.dailyBudgetMinor}
                onChange={(event) =>
                  setForm({
                    ...form,
                    dailyBudgetMinor: Number(event.target.value),
                  })
                }
              />
            </div>
            <div>
              <Label>
                {tr
                  ? translateUi(uiLanguage, "Toplam bütçe (minor unit)")
                  : translateUi(uiLanguage, "Lifetime budget (minor unit)")}
              </Label>
              <Input
                className="mt-1"
                type="number"
                min={1}
                max={maximumBudget || undefined}
                value={form.lifetimeBudgetMinor}
                onChange={(event) =>
                  setForm({
                    ...form,
                    lifetimeBudgetMinor: Number(event.target.value),
                  })
                }
              />
            </div>
            <div>
              <Zone zone={zone} change={setZone} tr={tr}/>
              <Label>{tr ? translateUi(uiLanguage, "Başlangıç") : translateUi(uiLanguage, "Starts at")}</Label>
              <Input
                className="mt-1"
                type="datetime-local"
                value={form.startsAt}
                onChange={(event) =>
                  setForm({ ...form, startsAt: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Bitiş") : translateUi(uiLanguage, "Ends at")}</Label>
              <Input
                className="mt-1"
                type="datetime-local"
                value={form.endsAt}
                onChange={(event) =>
                  setForm({ ...form, endsAt: event.target.value })
                }
              />
            </div>
            <p className="sm:col-span-2 text-xs text-muted-foreground">
              {tr
                ? translateUi(uiLanguage, "Para birimi reklam hesabından gelir: {value0}. CREATE işlemi harcama başlatmaz; kampanya sağlayıcıda PAUSED açılır.", undefined, { value0: String(selectedAccount?.currency_code ?? "—") })
                : translateUi(uiLanguage, "Currency comes from the ad account: {value0}. CREATE never starts spending; the provider campaign is provisioned PAUSED.", undefined, { value0: String(selectedAccount?.currency_code ?? "—") })}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createCampaign.isPending ||
                !form.accountId ||
                !form.briefId ||
                !form.name ||
                !resolveSchedule(form.startsAt,zone) ||
                !resolveSchedule(form.endsAt,zone)
              }
              onClick={() => createCampaign.mutate()}
            >
              {createCampaign.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {tr ? translateUi(uiLanguage, "Onaya gönder") : translateUi(uiLanguage, "Send for approval")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(budgetCampaign)}
        onOpenChange={(open) => !open && setBudgetCampaign(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "Bütçe değişikliği") : translateUi(uiLanguage, "Budget change")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2 sm:grid-cols-2">
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Günlük minor unit") : translateUi(uiLanguage, "Daily minor units")}</Label>
              <Input
                className="mt-1"
                type="number"
                min={1}
                value={budgetForm.dailyBudgetMinor}
                onChange={(event) =>
                  setBudgetForm({
                    ...budgetForm,
                    dailyBudgetMinor: Number(event.target.value),
                  })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Toplam minor unit") : translateUi(uiLanguage, "Lifetime minor units")}</Label>
              <Input
                className="mt-1"
                type="number"
                min={1}
                max={maximumBudget || undefined}
                value={budgetForm.lifetimeBudgetMinor}
                onChange={(event) =>
                  setBudgetForm({
                    ...budgetForm,
                    lifetimeBudgetMinor: Number(event.target.value),
                  })
                }
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBudgetCampaign(null)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createAction.isPending ||
                budgetForm.lifetimeBudgetMinor < budgetForm.dailyBudgetMinor
              }
              onClick={() =>
                budgetCampaign &&
                createAction.mutate({
                  campaignId: budgetCampaign.id,
                  action: "UPDATE_BUDGET",
                  ...budgetForm,
                })
              }
            >
              {tr ? translateUi(uiLanguage, "Onaya gönder") : translateUi(uiLanguage, "Send for approval")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(rejectOperation)}
        onOpenChange={(open) => !open && setRejectOperation(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "İşlemi reddet") : translateUi(uiLanguage, "Reject operation")}
            </DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <Label>{tr ? translateUi(uiLanguage, "Gerekçe") : translateUi(uiLanguage, "Reason")}</Label>
            <Textarea
              className="mt-1"
              value={rejectionReason}
              onChange={(event) => setRejectionReason(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOperation(null)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={!rejectionReason.trim() || review.isPending}
              onClick={() =>
                rejectOperation &&
                review.mutate({
                  operationId: rejectOperation,
                  decision: "REJECT",
                  reason: rejectionReason.trim(),
                })
              }
            >
              {tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
