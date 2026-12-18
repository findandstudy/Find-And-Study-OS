import {ReportPeriod,Outcomes,spendAmount,initialRange,type OutcomeRow} from "./SocialOutcomes";
import {SocialCalendar,Pager,Zone,currentZone,resolveSchedule} from "./SocialCalendar";
import {SocialCatalogPlan,type SocialSelection} from "./SocialCatalogPlan";
import { SocialPreview, type PreviewData } from "./SocialPreview";
import { AdminPageActions, AdminPageDescription, AdminPageHeader, AdminPageTitle } from "@/components/layout/AdminPage";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { reconcileSelection, type PlanTarget, type Selection } from "./socialPlanning";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { useAppDialogs } from "@/components/AppDialogsProvider";
import { useToast } from "@/hooks/use-toast";
import {
  uploadSocialMediaFile,
  type SocialMediaAsset,
} from "@/lib/uploadSocialMediaFile";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Clock3,
  ExternalLink,
  FileText,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Target,
  Trash2,
  Upload,
  Users,
  WandSparkles,
  WalletCards,
} from "lucide-react";
import SocialAdvertisingPanel from "./SocialAdvertisingPanel";

type SocialContext = {
  workerScopeReady?:boolean;
  publisherConfigured?:boolean;
  enabled: boolean;
  mode: "off" | "read" | "manage";
  reason?: string | null;
  publishingEnabled: boolean;
  publicationGate?: { reason: string | null; allowedProviders: string[] };
  performanceGate?: {
    enabled: boolean;
    workerEnabled: boolean;
    reason: string | null;
    allowedProviders: string[];
  };
  creativeGate?: {
    enabled: boolean;
    workerEnabled: boolean;
    generationEnabled: boolean;
    reason: string | null;
    allowedProviders: string[];
  };
  advertisingGate?: {
    enabled: boolean;
    workerEnabled: boolean;
    connectivityEnabled: boolean;
    providerAdvertisingEnabled: boolean;
    reason: string | null;
    allowedProviders: string[];
    maximumCampaignBudgetMinor: number | null;
  };
  providerConnectionGate?: {
    enabled: boolean;
    reason: string | null;
    allowedProviders: string[];
  };
  tenantId?: string;
  organizationId?: string;
};

type SocialBrief = PreviewData & {channel_copy:Record<string,string>;
  destination_name?:string;university_name?:string;program_name?:string;heygen_plan?:{body:{script:string;voice_id:string;avatar_id:string}};
  version:string; objective:string; audience:string; last_comment:string|null;
  id: string;
  title: string;
  content_kind: string;
  channels: string[];
  locales: string[];
  media_refs: Array<{ kind: "image" | "video"; ref: string }>;
  tracking_key: string;
  status: "DRAFT" | "IN_REVIEW" | "APPROVED" | "REJECTED" | "ARCHIVED";
  scheduled_for: string | null;
  created_by_legacy_user_id: number;
  reviewed_by_legacy_user_id: number | null;
  created_at: string;
  updated_at: string;
};

type SocialOverview = {moreBriefs?:boolean;
  briefCounts: Array<{ status: string; count: number | string }>;
  accountCounts: Array<{ status: string; count: number | string }>;
  publicationCounts: Array<{ status: string; count: number | string }>;
  briefs: SocialBrief[];
  publishingEnabled: boolean;
  workerHealth: Array<{
    kind: "publication" | "performance" | "creative" | "advertising";
    expected: boolean;
    status: "DISABLED" | "READY" | "RELEASE_MISMATCH" | "STALE";
    activeWorkers: number;
    currentReleaseWorkers: number;
    lastSeenAt: string | null;
    reason: string | null;
  }>;
};

type SocialAccount = {
  integration_ready: boolean;
  id: string;
  provider: string;
  account_key: string;
  display_name: string;
  account_kind: "PROFILE" | "PAGE" | "CHANNEL" | "AD_ACCOUNT";
  currency_code: string | null;
  integration_key: string | null;
  status: string;
  verified_at: string | null;
  last_verification_at: string | null;
  last_verification_error_code: string | null;
  created_at: string;
  updated_at: string;
};

type SocialMetrics = Partial<
  Record<
    | "impressions"
    | "reach"
    | "views"
    | "engagements"
    | "reactions"
    | "comments"
    | "shares"
    | "saves"
    | "clicks"
    | "linkClicks"
    | "videoViews"
    | "watchTimeSeconds"
    | "followersGained"
    | "spendMinor"
    | "conversions"
    | "leads",
    number
  >
>;

type SocialPerformanceItem = {
  publication_id: string;
  title: string;
  provider: string;
  account_name: string;
  published_at: string;
  sync_status: string | null;
  next_sync_at: string | null;
  last_success_at: string | null;
  last_error_code: string | null;
  consecutive_failure_count: number | null;
  metrics: SocialMetrics | null;
  observed_at: string | null;
};

type SocialPerformanceResponse = {
  totals:Partial<Record<keyof SocialMetrics,string|null>> & {observed?:number;total?:number;oldest_observation?:string|null;newest_observation?:string|null};more:boolean;
  data: SocialPerformanceItem[];
  performanceWorkerEnabled: boolean;
  performanceGate?: {
    enabled: boolean;
    workerEnabled: boolean;
    reason: string | null;
    allowedProviders: string[];
  };
  providerConnectionGate: {
    enabled: boolean;
    reason: string | null;
    allowedProviders: string[];
  };
};

type SocialAttributionResponse = {
  groups:OutcomeRow[];moreGroups:boolean;more:boolean;
  period: { from: string; to: string };
  summary: {
    tracked_leads: number;
    converted_students: number;
    applications: number;
  };
  providerMetrics: {
    provider_clicks: string|null;
    provider_leads: string|null;
    provider_conversions: string|null;
  };
  applicationStages: Array<{ application_stage: string; count: number }>;
  spendByCurrency: Array<{ currency_code: string; spend_minor: string;days:number }>;
  briefs: Array<{
    brief_id: string;
    title: string;
    campaign_key: string | null;
    tracking_key: string;
    tracked_leads: number;
    converted_students: number;
    applications: number;
  }>;
};

type SocialCreativeRequest = {
  source_version:string|null;current_version:string;
  id: string;
  brief_id: string;
  brief_title: string;
  output_kind: "CAPTION" | "IMAGE" | "VIDEO";
  provider: string;
  integration_key: string;
  model: string | null;
  locale: string;
  prompt: string;
  negative_prompt: string | null;
  aspect_ratio: string | null;
  duration_seconds: number | null;
  max_cost_minor: number;
  currency_code: string;
  status: string;
  attempt_count: number;
  failure_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  result_caption: string | null;
  generated_asset_id: string | null;
  generated_asset_path: string | null;
  generated_asset_kind: "image" | "video" | null;
  resolved_model: string | null;
  usage: Record<string, number | string> | null;
  applied_at: string | null;
  last_error_code: string | null;
  created_by_legacy_user_id: number;
  approved_by_legacy_user_id: number | null;
  approved_at: string | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
};

type SocialCreativeResponse = {more?:boolean;
  data: SocialCreativeRequest[];
  creativeGate: NonNullable<SocialContext["creativeGate"]>;
};

type SocialPublication = PreviewData & {
  delivery_blocked?: boolean;
  reconciliation:{outcome:string}|null;channel:string|null;time_zone:string;tracking_key:string|null;
  id: string;
  brief_id: string;
  account_id: string;
  title: string;
  content_kind: string;
  provider: string;
  account_name: string;
  scheduled_for: string;
  status: string;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_error_code: string | null;
  published_at: string | null;
  created_by_legacy_user_id: number;
  approved_by_legacy_user_id: number | null;
};

type Integration = {
  key: string;
  name: string;
  category: string;
};

import { channels as CHANNELS, names, formats, researchOnly, captionIdeas, formatIssue } from "./socialChannelPlan";
const CONTENT_KINDS = [
  "POST",
  "STORY",
  "REEL",
  "VIDEO",
  "ARTICLE",
  "AD_CREATIVE",
] as const;

function numericCounts(
  rows: Array<{ status: string; count: number | string }>,
): Record<string, number> {
  return Object.fromEntries(
    rows.map((row) => [row.status, Number(row.count) || 0]),
  );
}

function statusTone(status: string): string {
  if (
    status === "APPROVED" ||
    status === "VERIFIED" ||
    status === "PUBLISHED" ||
    status === "GENERATED"
  )
    return "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300";
  if (
    status === "REJECTED" ||
    status === "FAILED" ||
    status === "DEAD_LETTER" ||
    status === "REAUTH_REQUIRED"
  )
    return "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300";
  if (status === "IN_REVIEW" || status === "PENDING_APPROVAL")
    return "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300";
  return "bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-300";
}

function date(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : "—";
}

function metric(value: number | string | null | undefined): string {
  if(value==null||!Number.isFinite(Number(value)))return "—";
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
    Number(value),
  );
}

function requestKey(prefix: string): string {
  return `${prefix}:${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

export default function SocialOperations() {
  const { requestText, confirmAction } = useAppDialogs();
  const { lang: uiLanguage } = useUiLanguage();
  const { user, hasPermission } = useAuth(true);
  const { lang } = useI18n();
  const tr = lang === "tr";
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [catalog,setCatalog]=useState<SocialSelection>({});
  const [avatar,setAvatar]=useState({avatarId:"",voiceId:"",script:"",aspectRatio:"9:16"});
  const [briefOpen, setBriefOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [linkId,setLinkId] = useState<string>();
  const [publicationOpen, setPublicationOpen] = useState(false);
  const [creativeOpen, setCreativeOpen] = useState(false);
  const [briefMediaAssets, setBriefMediaAssets] = useState<SocialMediaAsset[]>(
    [],
  );
  const [mediaUploading, setMediaUploading] = useState(false);
  const [briefForm, setBriefForm] = useState({
    title: "",
    objective: "",
    audience: "",
    contentKind: "POST",
    locales: "tr,en",
    channels: ["instagram"] as string[],
    campaignKey: "",
    caption: "",
    scheduledFor: "",
    utmCampaign: "",
  });
  const [accountForm, setAccountForm] = useState({
    provider: "meta",
    accountKey: "",
    displayName: "",
    accountKind: "PROFILE" as
      | "PROFILE"
      | "PAGE"
      | "CHANNEL"
      | "AD_ACCOUNT",
    currencyCode: "",
    integrationKey: "",
    externalAccountRef: "",
  });
  const [briefPage,setBriefPage]=useState(0),[publicationPage,setPublicationPage]=useState(0),[creativePage,setCreativePage]=useState(0);
  const [filter,setFilter]=useState<SocialSelection>({});
  const [variants,setVariants]=useState<Record<string,string>>({});
  const languages = [...new Set(briefForm.locales.split(",").map(l=>l.trim()).filter(l=>/^[a-z]{2}(?:-[A-Z]{2})?$/.test(l)))];
  const activeVariants=Object.fromEntries(Object.entries(variants).filter(([key,text])=>{
    const [ch,lang]=key.split(":");
    return text.trim() && briefForm.channels.includes(ch) &&
      (!lang || (briefForm.contentKind!=="AD_CREATIVE" && languages.includes(lang)));
  }).map(([k,v])=>[k,v.trim()]));
  const [replacement,replace]=useState<SocialPublication|null>(null);
  const [targets,choose]=useState<Selection>({});
  const [planScope,setPlanScope]=useState("");
  const [selectionChanged,notifyChange]=useState(false);
  const activePlan=useRef(false);
  const [zone,setZone]=useState(currentZone);
  const [publicationForm, setPublicationForm] = useState({
    briefId: "",
    scheduledFor: "",
    maxAttempts: 5,
  });
  const [creativeForm, setCreativeForm] = useState({
    briefId: "",
    outputKind: "CAPTION" as "CAPTION" | "IMAGE" | "VIDEO",
    provider: "anthropic",
    integrationKey: "",
    model: "",
    locale: "tr",
    prompt: "",
    negativePrompt: "",
    aspectRatio: "1:1" as "1:1" | "4:5" | "9:16" | "16:9",
    durationSeconds: 10,
    maxCostMinor: 100,
    currencyCode: "USD",
    maxAttempts: 3,
  });

  const context = useQuery<SocialContext>({
    queryKey: ["social-operations", "context",user?.id],
    enabled:!!user?.id, gcTime:0,
    queryFn: () => customFetch("/api/social/context"),
    retry: false,
  });
  const enabled = !!user?.id && !context.isError && context.data?.enabled === true && !!context.data.tenantId && !!context.data.organizationId;
  const scope=enabled?[user?.id,context.data?.tenantId,context.data?.organizationId].join("/"):"";
  const filters=new URLSearchParams({offset:String(briefPage*50)});
  if(filter.destination)filters.set("destinationId",String(filter.destination.id));
  if(filter.university)filters.set("universityId",String(filter.university.id));
  if(filter.program)filters.set("programId",String(filter.program.id));
  const planActive = enabled && publicationOpen && scope === planScope &&
    context.data?.mode === "manage" && hasPermission("social.manage");
  useLayoutEffect(() => {
    activePlan.current = planActive;
    if (publicationOpen && !planActive) {
      setPublicationOpen(false);
      choose({});
      replace(null);
    }
    return () => { activePlan.current = false; };
  }, [planActive, publicationOpen, scope]);
  const eligible=useQuery<{data:PlanTarget[]}>({
    queryKey:["social-operations","targets",scope,publicationForm.briefId],
    queryFn:({signal})=>customFetch("/api/social/briefs/"+publicationForm.briefId+"/targets",{signal}),
    enabled:planActive && !!publicationForm.briefId, retry:false,
    staleTime:0, gcTime:0, refetchOnWindowFocus:"always",
  });
  const targetsReady = planActive && !!publicationForm.briefId && eligible.isSuccess &&
    eligible.fetchStatus === "idle" && Array.isArray(eligible.data.data);
  const available = targetsReady ? eligible.data!.data.filter(
    row => !replacement || replacement.account_id === row.accountId
  ) : [];
  useEffect(() => {
    if (!targetsReady || !eligible.data) return;
    const next = reconcileSelection(targets, eligible.data.data, replacement?.account_id);
    if (Object.keys(next).length < Object.keys(targets).length) notifyChange(true);
    if (next !== targets) choose(next);
  }, [targetsReady, eligible.data, replacement, targets]);
  const selectionValid = targetsReady && Object.keys(targets).length > 0 &&
    Object.keys(targets).length <= 20 && reconcileSelection(targets, available) === targets;
  const scheduled=resolveSchedule(publicationForm.scheduledFor,zone);
  const overview = useQuery<SocialOverview>({
    queryKey: ["social-operations", "overview",scope,filters.toString()],
    queryFn: () => customFetch("/api/social/overview?"+filters),
    enabled,
    retry: false,
  });
  const accounts = useQuery<{ data: SocialAccount[] }>({
    queryKey: ["social-operations", "accounts",scope],
    queryFn: () => customFetch("/api/social/accounts"),
    enabled,
    retry: false,
  });
  const publications = useQuery<{ data: SocialPublication[];more:boolean }>({
    queryKey: ["social-operations", "publications",scope,publicationPage],
    queryFn: () => customFetch("/api/social/publications?limit=50&offset="+publicationPage*50),
    enabled,
    retry: false,
  });
  const [period,changePeriod]=useState(initialRange),[group,selectGroup]=useState("content");
  const [perfPage,perfSet]=useState(0),[crmPage,crmSet]=useState(0),[groupsPage,groupsSet]=useState(0);
  const periodFields=<ReportPeriod tr={tr} range={period} set={v=>{changePeriod(v);perfSet(0);crmSet(0);groupsSet(0)}}/>;
  const rangeFilter=new URLSearchParams(period).toString();
  const performance = useQuery<SocialPerformanceResponse>({
    queryKey: ["social-operations", "performance",scope,period,perfPage],
    queryFn: () => customFetch("/api/social/performance?limit=50&offset="+perfPage*50+"&"+rangeFilter),
    enabled,
    retry: false,
  });
  const attribution = useQuery<SocialAttributionResponse>({
    queryKey: ["social-operations", "attribution",scope,period,group,crmPage,groupsPage],
    queryFn: () => customFetch("/api/social/attribution?limit=50&offset="+crmPage*50+"&dimension="+group+"&groupOffset="+groupsPage*50+"&"+rangeFilter),
    enabled,
    retry: false,
  });
  const creatives = useQuery<SocialCreativeResponse>({
    queryKey: ["social-operations", "creative-requests",scope,creativePage],
    queryFn: () => customFetch("/api/social/creative-requests?limit=50&offset="+creativePage*50),
    enabled,
    retry: false,
  });
  const creativeIntegrations = useQuery<{ data: Integration[] }>({
    queryKey: ["social-operations", "creative-integrations",scope],
    queryFn: () => customFetch("/api/social/creative-integrations"),
    enabled,
    retry: false,
  });
  const accountIntegrations = useQuery<{ data: Integration[] }>({
    queryKey: ["social-operations", "account-integrations",scope],
    queryFn: () => customFetch("/api/social/account-integrations"),
    enabled,
    retry: false,
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "overview"],
      }),
      queryClient.invalidateQueries({queryKey:["social-operations","targets",scope]}),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "accounts"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "publications"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "performance"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "attribution"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["social-operations", "creative-requests"],
      }),
    ]);
  };

  const createBrief = useMutation({
    mutationFn: () =>
      customFetch("/api/social/briefs", {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-brief-create"),
          channelCopy:activeVariants,
          destinationId:catalog.destination?.id,universityId:catalog.university?.id,programId:catalog.program?.id,
          heygen:["VIDEO","REEL"].includes(briefForm.contentKind)&&(avatar.avatarId||avatar.voiceId||avatar.script)?avatar:undefined,
          title: briefForm.title,
          objective: briefForm.objective,
          audience: briefForm.audience,
          contentKind: briefForm.contentKind,
          locales: briefForm.locales
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
          channels: briefForm.channels,
          campaignKey: briefForm.campaignKey.trim() || undefined,
          caption: briefForm.caption || undefined,
          mediaAssetIds: briefMediaAssets.map((asset) => asset.id),
          utm: {
            source: "social",
            medium: "social",
            campaign: briefForm.utmCampaign.trim() || undefined,
          },
        }),
      }),
    onSuccess: async () => {
      setBriefOpen(false);setCatalog({});setVariants({});setBriefPage(0);setFilter({});setAvatar({avatarId:"",voiceId:"",script:"",aspectRatio:"9:16"});
      setBriefMediaAssets([]);
      setBriefForm((current) => ({
        ...current,
        title: "",
        objective: "",
        audience: "",
        caption: "",
        campaignKey: "",
        scheduledFor: "",
        utmCampaign: "",
      }));
      await invalidate();
      toast({
        title: tr ? translateUi(uiLanguage, "İçerik brief'i oluşturuldu") : translateUi(uiLanguage, "Content brief created"),
      });
    },
    onError: (error) =>
      toast({
        title: tr ? translateUi(uiLanguage, "Brief oluşturulamadı") : translateUi(uiLanguage, "Brief could not be created"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const uploadBriefMedia = async (files: FileList | null) => {
    if (!files?.length) return;
    const available = 10 - briefMediaAssets.length;
    if (files.length > available) {
      toast({
        title: tr ? translateUi(uiLanguage, "En fazla 10 medya dosyası") : translateUi(uiLanguage, "Maximum 10 media files"),
        variant: "destructive",
      });
      return;
    }
    setMediaUploading(true);
    const uploaded = [...briefMediaAssets];
    try {
      for (const file of Array.from(files)) {
        const asset = await uploadSocialMediaFile(
          file,
          requestKey("social-media-register"),
        );
        uploaded.push(asset);
        setBriefMediaAssets([...uploaded]);
      }
      toast({
        title: tr ? translateUi(uiLanguage, "Medya güvenle eklendi") : translateUi(uiLanguage, "Media attached securely"),
      });
    } catch (error) {
      toast({
        title: tr ? translateUi(uiLanguage, "Medya yüklenemedi") : translateUi(uiLanguage, "Media upload failed"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    } finally {
      setMediaUploading(false);
    }
  };

  const createAccount = useMutation({
    mutationFn: () =>
      customFetch("/api/social/accounts", {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-account-create"),
          linkDisconnectedId: linkId,
          provider: accountForm.provider,
          accountKey: accountForm.accountKey,
          displayName: accountForm.displayName,
          accountKind: accountForm.accountKind,
          currencyCode:
            accountForm.accountKind === "AD_ACCOUNT"
              ? accountForm.currencyCode.toUpperCase()
              : undefined,
          integrationKey: accountForm.integrationKey || undefined,
          externalAccountRef: accountForm.externalAccountRef || undefined,
        }),
      }),
    onSuccess: async () => {
      setAccountOpen(false);
      setAccountForm({
        provider: "meta",
        accountKey: "",
        displayName: "",
        accountKind: "PROFILE",
        currencyCode: "",
        integrationKey: "",
        externalAccountRef: "",
      });
      await invalidate();
      toast({
        title: !accountForm.integrationKey ? translateUi(uiLanguage,"Account saved without a connection","Hesap bağlantısız kaydedildi")
          : linkId ? translateUi(uiLanguage,"Integration linked. Verify account access.","Entegrasyon seçildi. Hesap erişimini doğrulayın.")
          : tr
          ? translateUi(uiLanguage, "Hesap kaydı eklendi; doğrulama bekliyor")
          : translateUi(uiLanguage, "Account registered; verification is pending"),
      });
    },
    onError: (error) =>
      toast({
        title: tr ? translateUi(uiLanguage, "Hesap eklenemedi") : translateUi(uiLanguage, "Account could not be added"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const verifyAccount = useMutation({
    mutationFn: (id: string) =>
      customFetch<{outcome:string;status:string;replay?:boolean}>(`/api/social/accounts/${id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-account-verify"),
        }),
      }),
    onSuccess: async (result) => {
      await invalidate();
      const verified = result.outcome === "VERIFIED" && result.status === "VERIFIED";
      toast({
        variant: verified ? "default" : "destructive",
        title: result.replay ? translateUi(uiLanguage,"Previous verification result. No new check ran.","Önceki kontrol sonucu gösteriliyor. Yeni kontrol yapılmadı.")
          : verified ? translateUi(uiLanguage,"Account access verified","Hesap erişimi doğrulandı")
          : result.outcome === "REAUTH_REQUIRED" ? translateUi(uiLanguage,"Check the account reference and reconnect.","Hesap referansını kontrol edip yeniden bağlayın.")
          : translateUi(uiLanguage,"Verification inconclusive. Try again.","Doğrulama sonuçlanmadı. Tekrar deneyin."),
      });
    },
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Hesap bağlantısı doğrulanamadı")
          : translateUi(uiLanguage, "Account connection could not be verified"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const submitBrief = useMutation({
    mutationFn: ({id, version}: {id:string; version:string}) =>
      customFetch(`/api/social/briefs/${id}/submit`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion:version, requestKey: requestKey("social-brief-submit") }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr ? translateUi(uiLanguage, "Onaya gönderilemedi") : translateUi(uiLanguage, "Could not submit for review"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const createPublication = useMutation({
    retry: false,
    mutationFn: async () => {
      const changed = translateUi(uiLanguage, "Review the available accounts again.", "Uygun hesapları tekrar kontrol edin.");
      if (!scheduled || !selectionValid || !activePlan.current) throw new Error(changed);
      // Never silently submit a smaller set if eligibility changed mid-plan.
      const fresh = await eligible.refetch({throwOnError:true});
      if (!activePlan.current || !fresh.isSuccess || fresh.fetchStatus !== "idle" ||
          !Array.isArray(fresh.data.data) || reconcileSelection(targets,fresh.data.data,replacement?.account_id) !== targets)
        throw new Error(changed);
      return customFetch("/api/social/publications", {
        method: "POST",
        body: JSON.stringify({
          briefId: publicationForm.briefId,
          targets:Object.entries(targets).map(([accountId,{channel,locale}])=>({accountId,channel,locale})),
          timeZone:zone, scheduledFor:scheduled,replaceId:replacement?.id,
          maxAttempts: publicationForm.maxAttempts,
          requestKey: requestKey("social-publication-create"),
        }),
      });
    },
    onSuccess: async () => {
      setPublicationOpen(false);choose({});replace(null);setPublicationPage(0);
      setPublicationForm({
        briefId: "",
            scheduledFor: "",
        maxAttempts: 5,
      });
      await invalidate();
      toast({
        title: tr ? translateUi(uiLanguage, "Yayın taslağı oluşturuldu") : translateUi(uiLanguage, "Publication draft created"),
      });
    },
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Yayın taslağı oluşturulamadı")
          : translateUi(uiLanguage, "Publication draft could not be created"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const submitPublication = useMutation({
    mutationFn: (id: string) =>
      customFetch(`/api/social/publications/${id}/submit`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-publication-submit"),
        }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Yayın onaya gönderilemedi")
          : translateUi(uiLanguage, "Publication could not be submitted"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const reviewPublication = useMutation({
    mutationFn: ({
      id,
      decision,
    }: {
      id: string;
      decision: "APPROVE" | "REJECT";
    }) =>
      customFetch(`/api/social/publications/${id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          requestKey: requestKey("social-publication-review"),
        }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Yayın kararı kaydedilemedi")
          : translateUi(uiLanguage, "Publication decision could not be saved"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const cancelPublication = useMutation({
    mutationFn: (id: string) =>
      customFetch(`/api/social/publications/${id}/cancel`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-publication-cancel"),
        }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Yayın iptal edilemedi")
          : translateUi(uiLanguage, "Publication could not be canceled"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const requestPerformanceSync = useMutation({
    mutationFn: (id: string) =>
      customFetch(`/api/social/performance/${id}/sync`, {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-performance-sync"),
        }),
      }),
    onSuccess: async () => {
      await invalidate();
      toast({
        title: tr
          ? translateUi(uiLanguage, "Performans yenileme kuyruğa alındı")
          : translateUi(uiLanguage, "Performance refresh queued"),
      });
    },
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "Performans yenileme başlatılamadı")
          : translateUi(uiLanguage, "Performance refresh could not be started"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const revise = useMutation({
    mutationFn: ({id,...data}:{id:string;expectedVersion:string;caption?:string;mediaAssetIds?:string[];alternativeId?:string;confirmOlderSource?:true;restoreVersion?:string})=>
      customFetch("/api/social/briefs/"+id+"/revise",{method:"POST",body:JSON.stringify({...data,requestKey:requestKey("social-revision")})}),
    onSuccess: invalidate,
    onError:()=>{void invalidate();toast({variant:"destructive",title:translateUi(uiLanguage, "Check the latest version and draft permissions.", "Sürümü ve taslak yetkisini kontrol edin.")})}
  });
  const reconcile = useMutation({
    mutationFn:({id,...data}:{id:string;outcome:string;evidence:string})=>customFetch("/api/social/publications/"+id+"/reconcile",
      {method:"POST",body:JSON.stringify({...data,requestKey:requestKey("social-reconcile")})}),onSuccess:invalidate,
    onError:()=>toast({variant:"destructive",title:translateUi(uiLanguage, "Delivery check failed", "Teslim kontrolü kaydedilemedi")})
  });
  const reviewBrief = useMutation({
    mutationFn: ({
      id, expectedVersion,
      decision, reason,
    }: { reason?:string; expectedVersion:string;
      id: string;
      decision: "APPROVE" | "REJECT";
    }) =>
      customFetch(`/api/social/briefs/${id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reason, expectedVersion, requestKey: requestKey("social-review"),
        }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr ? translateUi(uiLanguage, "İnceleme kaydedilemedi") : translateUi(uiLanguage, "Review could not be saved"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const createCreative = useMutation({
    mutationFn: () =>
      customFetch("/api/social/creative-requests", {
        method: "POST",
        body: JSON.stringify({
          requestKey: requestKey("social-creative-create"),
          briefId: creativeForm.briefId,
          outputKind: creativeForm.outputKind,
          provider: creativeForm.provider,
          integrationKey: creativeForm.integrationKey,
          model: creativeForm.model.trim() || undefined,
          locale: creativeForm.locale,
          prompt: creativeForm.prompt,
          negativePrompt:
            creativeForm.outputKind === "CAPTION"
              ? undefined
              : creativeForm.negativePrompt.trim() || undefined,
          aspectRatio:
            creativeForm.outputKind === "CAPTION"
              ? undefined
              : creativeForm.aspectRatio,
          durationSeconds:
            creativeForm.outputKind === "VIDEO"
              ? creativeForm.durationSeconds
              : undefined,
          maxCostMinor: creativeForm.maxCostMinor,
          currencyCode: creativeForm.currencyCode.toUpperCase(),
          maxAttempts: creativeForm.maxAttempts,
        }),
      }),
    onSuccess: async () => {
      setCreativeOpen(false);
      setCreativeForm((current) => ({
        ...current,
        briefId: "",
        prompt: "",
        negativePrompt: "",
      }));
      await invalidate();
      toast({
        title: tr
          ? translateUi(uiLanguage, "AI üretim isteği onaya gönderildi")
          : translateUi(uiLanguage, "AI generation request sent for approval"),
      });
    },
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "AI üretim isteği oluşturulamadı")
          : translateUi(uiLanguage, "AI generation request could not be created"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const reviewCreative = useMutation({
    mutationFn: ({
      id,
      decision,
      reason,
    }: {
      id: string;
      decision: "APPROVE" | "REJECT";
      reason?: string;
    }) =>
      customFetch(`/api/social/creative-requests/${id}/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reason,
          requestKey: requestKey("social-creative-review"),
        }),
      }),
    onSuccess: invalidate,
    onError: (error) =>
      toast({
        title: tr
          ? translateUi(uiLanguage, "AI üretim kararı kaydedilemedi")
          : translateUi(uiLanguage, "AI generation decision could not be saved"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      }),
  });

  const briefs = overview.data?.briefs ?? [];
  function startPlan(row?:SocialPublication){
    setPlanScope(scope);notifyChange(false);
    replace(row??null);setZone(row?.time_zone??currentZone);choose(row?.channel?{[row.account_id]:{channel:row.channel,locale:row.copy_locale??undefined}}:{});
    setPublicationForm({briefId:row?.brief_id??"",scheduledFor:"",maxAttempts:row?.max_attempts??5});
    setPublicationOpen(true);
  }
  const briefCounts = numericCounts(overview.data?.briefCounts ?? []);
  const accountCounts = numericCounts(overview.data?.accountCounts ?? []);
  const publicationCounts = numericCounts(
    overview.data?.publicationCounts ?? [],
  );
  const verifiedAccounts = (accounts.data?.data ?? []).filter(
    (account) => account.integration_ready && account.status === "VERIFIED",
  );
  const performanceTotals:SocialPerformanceResponse["totals"]=performance.isSuccess ? performance.data.totals??{} : {};
  const canManage =
    context.data?.mode === "manage" && hasPermission("social.manage");
  const canApprove = hasPermission("social.approve");
  const captionContext = [catalog.program?.name, catalog.university?.name,catalog.destination?.name].filter(Boolean).join(" · ") || briefForm.title;
  const draftIssues=briefForm.channels.map(channel=>({
    channel, issue:formatIssue(channel,briefForm.contentKind,briefMediaAssets.map(a=>a.media_kind))
  })).filter(r=>r.issue);
  const briefMediaValid = useMemo(() => {
    const videos = briefMediaAssets.filter(
      (asset) => asset.media_kind === "video",
    ).length;
    const images = briefMediaAssets.length - videos;
    if (["REEL", "VIDEO"].includes(briefForm.contentKind))
      return briefMediaAssets.length===0 || (videos === 1 && images === 0);
    if (briefForm.contentKind === "STORY")
      return (
        briefMediaAssets.length > 0 &&
        (videos === 0 || briefMediaAssets.length === 1)
      );
    if (briefForm.contentKind === "AD_CREATIVE")
      return briefMediaAssets.length > 0;
    return true;
  }, [briefForm.contentKind, briefMediaAssets]);

  if (context.isError || (!context.isPending && !enabled))return <Card><CardContent role="alert" className="p-6">
    {context.isError?(translateUi(uiLanguage, "Could not verify workspace access.", "Sosyal medya kapsamı doğrulanamadı.")):(translateUi(uiLanguage, "Organization not ready.", "Organizasyon kapsamı hazır değil."))}
    <Button variant="link" onClick={()=>void context.refetch()}>{translateUi(uiLanguage, "Retry", "Tekrar dene")}</Button>
  </CardContent></Card>;
  if (context.isPending)
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-xl bg-muted" />
        <div className="h-96 animate-pulse rounded-xl bg-muted" />
      </div>
    );

  return (
    <div className="space-y-5">
      <AdminPageHeader>
        <div>
          <AdminPageTitle>
            {tr ? translateUi(uiLanguage, "Sosyal Medya Operasyonları") : translateUi(uiLanguage, "Social Media Operations")}
          </AdminPageTitle>
          <AdminPageDescription>
            {tr
              ? translateUi(uiLanguage, "Çoklu hesap, içerik brief'i, maker-checker onayı, yayın takvimi, UTM ve performans kanıtını tek alanda yönetir.")
              : translateUi(uiLanguage, "Manages multi-account registry, content briefs, maker-checker approval, publishing calendar, UTM and performance evidence in one place.")}
          </AdminPageDescription>
        </div>
        <AdminPageActions>
          <Button variant="outline" asChild>
            <a href="/admin/settings">
              <Settings className="mr-2 size-4" />
              {tr ? translateUi(uiLanguage, "Bağlantılar") : translateUi(uiLanguage, "Connections")}
            </a>
          </Button>
          <Button onClick={() => setBriefOpen(true)} disabled={!canManage}>
            <Plus className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Yeni brief") : translateUi(uiLanguage, "New brief")}
          </Button>
        </AdminPageActions>
      </AdminPageHeader>

      {context.data?.workerScopeReady===false && <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
        {translateUi(uiLanguage, "Planning is available. Automation requires the worker and CRM scopes to match.", "Planlama açık. Otomatik işlemler için çalışan servis ile CRM kapsamı eşleşmeli.")}</div>}
      {overview.isError&&<Button variant="outline" onClick={()=>void overview.refetch()}>{translateUi(uiLanguage, "Retry loading content", "İçerikleri yeniden yükle")}</Button>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          {
            label: translateUi(uiLanguage, "Draft", "Taslak"),
            value: briefCounts.DRAFT ?? 0,
            icon: FileText,
          },
          {
            label: translateUi(uiLanguage, "In review", "Onay bekliyor"),
            value: briefCounts.IN_REVIEW ?? 0,
            icon: Clock3,
          },
          {
            label: translateUi(uiLanguage, "Approved", "Onaylandı"),
            value: briefCounts.APPROVED ?? 0,
            icon: CheckCircle2,
          },
          {
            label: translateUi(uiLanguage, "Registered accounts", "Bağlı hesap"),
            value: Object.values(accountCounts).reduce(
              (sum, value) => sum + value,
              0,
            ),
            icon: Users,
          },
          {
            label: translateUi(uiLanguage, "Publishing queue", "Yayın kuyruğu"),
            value:
              (publicationCounts.APPROVED ?? 0) +
              (publicationCounts.QUEUED ?? 0) +
              (publicationCounts.RUNNING ?? 0),
            icon: Send,
          },
        ].map(({ label, value, icon: Icon }) => (
          <Card key={label}>
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className="mt-1 text-2xl font-semibold">{overview.isSuccess ? value : "—"}</p>
              </div>
              <div className="rounded-xl bg-primary/10 p-2.5 text-primary">
                <Icon className="size-5" />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" />
        <span>
          {tr
            ? context.data?.publishingEnabled
              ? translateUi(uiLanguage, "Yayın worker'ı yalnız ikinci onaydan sonra çalışır; başarı ancak provider receipt ve post referansı doğrulanınca kaydedilir.")
              : translateUi(uiLanguage, "Gerçek provider yayını güvenlik kapısında kapalıdır ({value0}). İçerik ve yayın onayı birbirinden ayrıdır.", undefined, { value0: String(context.data?.publicationGate?.reason ?? "SOCIAL_PROVIDER_PUBLISHING_DISABLED") })
            : context.data?.publishingEnabled
              ? translateUi(uiLanguage, "The publishing worker runs only after a second approval; success is recorded only with verified provider receipt and post references.")
              : translateUi(uiLanguage, "Real provider publishing is safety-gated ({value0}). Content and publication approvals are separate.", undefined, { value0: String(context.data?.publicationGate?.reason ?? "SOCIAL_PROVIDER_PUBLISHING_DISABLED") })}
        </span>
      </div>

      {enabled && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(overview.data?.workerHealth ?? []).map((worker) => {
            const ready = worker.status === "READY";
            const disabled = worker.status === "DISABLED";
            return (
              <Card
                key={worker.kind}
                className={
                  ready
                    ? "border-emerald-200 dark:border-emerald-900"
                    : disabled
                      ? "border-border"
                      : "border-amber-300 dark:border-amber-900"
                }
              >
                <CardContent className="flex flex-wrap items-start justify-between gap-3 p-4 xl:flex-nowrap">
                  <div className="flex min-w-0 items-start gap-3">
                    <div
                      className={`rounded-xl p-2.5 ${
                        ready
                          ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                          : disabled
                            ? "bg-muted text-muted-foreground"
                            : "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300"
                      }`}
                    >
                      <Activity className="size-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium">
                        {worker.kind === "publication"
                          ? tr
                            ? translateUi(uiLanguage, "Yayın worker'ı")
                            : translateUi(uiLanguage, "Publication worker")
                          : worker.kind === "performance"
                            ? tr
                              ? translateUi(uiLanguage, "Performans worker'ı")
                              : translateUi(uiLanguage, "Performance worker")
                            : worker.kind === "creative"
                              ? tr
                                ? translateUi(uiLanguage, "AI üretim worker'ı")
                                : translateUi(uiLanguage, "AI creative worker")
                              : tr
                                ? translateUi(uiLanguage, "Reklam worker'ı")
                                : translateUi(uiLanguage, "Advertising worker")}
                      </p>
                      <p className="mt-1 break-words text-xs text-muted-foreground">
                        {disabled
                          ? tr
                            ? translateUi(uiLanguage, "Güvenlik kapısında kapalı ({value0}).", undefined, { value0: String(worker.reason ?? "DISABLED") })
                            : translateUi(uiLanguage, "Disabled by safety gate ({value0}).", undefined, { value0: String(worker.reason ?? "DISABLED") })
                          : ready
                            ? tr
                              ? translateUi(uiLanguage, "{value0} güncel release worker'ı canlı.", undefined, { value0: String(worker.currentReleaseWorkers) })
                              : translateUi(uiLanguage, "{value0} current-release worker(s) are live.", undefined, { value0: String(worker.currentReleaseWorkers) })
                            : tr
                              ? translateUi(uiLanguage, "Worker bekleniyor fakat güncel release heartbeat'i alınamıyor.")
                              : translateUi(uiLanguage, "Worker is expected but no current-release heartbeat is available.")}
                      </p>
                      {!disabled && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {tr ? translateUi(uiLanguage, "Son sinyal") : translateUi(uiLanguage, "Last signal")}:{" "}
                          {date(worker.lastSeenAt)}
                        </p>
                      )}
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={
                      ready
                        ? "border-emerald-300 text-emerald-700 dark:text-emerald-300"
                        : disabled
                          ? "text-muted-foreground"
                          : "border-amber-300 text-amber-700 dark:text-amber-300"
                    }
                  >
                    {worker.status}
                  </Badge>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Tabs defaultValue="calendar" className="space-y-4">
        <TabsList className="h-auto w-full justify-start overflow-x-auto rounded-xl bg-muted/60 p-1">
          <TabsTrigger value="calendar">
            <CalendarDays className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Takvim") : translateUi(uiLanguage, "Calendar")}
          </TabsTrigger>
          <TabsTrigger value="briefs">
            <FileText className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "İçerikler") : translateUi(uiLanguage, "Content")}
          </TabsTrigger>
          <TabsTrigger value="creative">
            <WandSparkles className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "AI stüdyo") : translateUi(uiLanguage, "AI studio")}
          </TabsTrigger>
          <TabsTrigger value="accounts">
            <Link2 className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Hesaplar") : translateUi(uiLanguage, "Accounts")}
          </TabsTrigger>
          <TabsTrigger value="publications">
            <Send className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Yayın kuyruğu") : translateUi(uiLanguage, "Publishing queue")}
          </TabsTrigger>
          <TabsTrigger value="performance">
            <BarChart3 className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Performans") : translateUi(uiLanguage, "Performance")}
          </TabsTrigger>
          <TabsTrigger value="attribution">
            <Target className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "CRM katkısı") : translateUi(uiLanguage, "CRM attribution")}
          </TabsTrigger>
          <TabsTrigger value="advertising">
            <WalletCards className="mr-2 size-4" />
            {tr ? translateUi(uiLanguage, "Reklam yönetimi") : translateUi(uiLanguage, "Advertising")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="calendar"><SocialCalendar tr={tr} scope={scope} onPlan={canManage?()=>startPlan():undefined}/></TabsContent>

        <TabsContent value="briefs">
          <SocialCatalogPlan tr={tr} scope={scope} v={filter} set={v=>{setFilter(v);setBriefPage(0)}}/>
          <Pager page={briefPage} set={setBriefPage} more={overview.data?.moreBriefs} tr={tr}/>
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base">
                    {tr
                      ? translateUi(uiLanguage, "İçerik üretim ve onay kuyruğu")
                      : translateUi(uiLanguage, "Content production and approval queue")}
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "AI üretimi daha sonra aynı brief'e taslak öneri olarak bağlanacak; kendiliğinden onay veya yayın yapamaz.")
                      : translateUi(uiLanguage, "AI generation will attach as a draft suggestion to the same brief; it cannot approve or publish itself.")}
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={() => setBriefOpen(true)}
                  disabled={!canManage}
                >
                  <Plus className="mr-2 size-4" />
                  {tr ? translateUi(uiLanguage, "Brief") : translateUi(uiLanguage, "Brief")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {overview.isError ? <div role="alert">{translateUi(uiLanguage,"Could not load this list.","Liste yüklenemedi.")} <Button variant="link" onClick={()=>void overview.refetch()}>{translateUi(uiLanguage,"Retry","Tekrar dene")}</Button></div>
              : overview.isPending ? <p role="status">…</p> : briefs.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {tr ? translateUi(uiLanguage, "Henüz brief yok.") : translateUi(uiLanguage, "No briefs yet.")}
                </p>
              ) : (
                <div className="space-y-3">
                  {briefs.map((brief) => (
                    <div key={brief.id} className="rounded-xl border p-4">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{brief.title}</p>
                            <Badge
                              className={`border-0 ${statusTone(brief.status)}`}
                            >
                              {brief.status}
                            </Badge>
                            <Badge variant="outline">
                              {brief.content_kind}
                            </Badge>
                            {brief.media_refs.length > 0 && (
                              <Badge variant="outline">
                                <Paperclip className="mr-1 size-3" />
                                {brief.media_refs.length}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-2 text-xs text-muted-foreground">
                            {brief.channels.join(" · ")} ·{" "}
                            {brief.locales.join(" · ")} ·{" "}

                          </p>
                        <p className="text-sm text-primary">{[brief.destination_name,brief.university_name,brief.program_name].filter(Boolean).join(" · ")}</p>
                        {brief.heygen_plan&&<details className="text-sm"><summary>HeyGen · {translateUi(uiLanguage, "Plan only", "Yalnız plan")}</summary>
                         <p>{brief.heygen_plan.body.avatar_id} · {brief.heygen_plan.body.voice_id}</p><p>{brief.heygen_plan.body.script}</p></details>}
                        <p className="mt-1 text-xs">{brief.objective} · {brief.audience} · v{brief.version}</p>
                        {brief.last_comment&&<p className="my-2 break-words text-sm text-amber-700">{brief.last_comment}</p>}
                        {Object.entries(brief.channel_copy??{}).map(([channel,caption])=><p key={channel} className="mt-2 whitespace-pre-wrap break-words text-sm"><strong>{channel}</strong> · {caption}</p>)}
                        <SocialPreview item={brief} label={brief.channels.join(" · ")} tr={tr} when={brief.scheduled_for} open={brief.status==="IN_REVIEW"}/>
                        {canManage && brief.created_by_legacy_user_id===user?.id && ["DRAFT","REJECTED"].includes(brief.status)&&
                        <form className="mt-3 space-y-2" key={brief.version} onSubmit={async e=>{
                          e.preventDefault();
                          const fields=new FormData(e.currentTarget);
                          const copy=String(fields.get("copy")??"").trim();
                          const file=fields.get("video");
                          const update={id:brief.id,expectedVersion:brief.version,caption:copy||undefined};
                          if(file instanceof File&&file.size>0){
                            setMediaUploading(true);
                            try{
                              const asset=await uploadSocialMediaFile(file,requestKey("social-media-register"));
                              revise.mutate({...update,mediaAssetIds:[asset.id]});
                            }catch{
                              toast({variant:"destructive",title:translateUi(uiLanguage,"Media upload failed")});
                            }finally{setMediaUploading(false)}
                          }else if(copy){
                            revise.mutate(update);
                          }
                        }}>
                          <textarea className="w-full rounded-lg border bg-background p-2 text-sm" aria-label={translateUi(uiLanguage, "Caption", "Yayın metni")} name="copy" maxLength={10000} defaultValue={brief.caption??""}/>
                          {["REEL","VIDEO"].includes(brief.content_kind)&&<label className="grid gap-2 text-xs text-muted-foreground">
                            {translateUi(uiLanguage,brief.media_refs.length?"Replace media with this version":"Media files")} · MP4 ≤ 25 MB
                            <Input type="file" accept="video/mp4" name="video" disabled={mediaUploading||revise.isPending} className="min-w-0 text-xs"/>
                          </label>}
                          <Button size="sm" variant="outline" disabled={revise.isPending||mediaUploading}>{mediaUploading?translateUi(uiLanguage,"Uploading…"):translateUi(uiLanguage, "Save new version", "Yeni sürümü kaydet")}</Button>
                          {Number(brief.version)>1&&<Button type="button" size="sm" variant="link" disabled={revise.isPending}
                            onClick={()=>revise.mutate({id:brief.id,expectedVersion:brief.version,restoreVersion:String(Number(brief.version)-1)})}>{translateUi(uiLanguage, "Restore previous version", "Önceki sürümü geri al")}</Button>}
                        </form>}

                        </div>
                        <div className="flex gap-2">
                          {brief.status === "DRAFT" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={!canManage || submitBrief.isPending||mediaUploading||revise.isPending||(["VIDEO","REEL"].includes(brief.content_kind)&&!brief.media_refs.length)}
                              onClick={() => submitBrief.mutate(brief)}
                            >
                              {tr ? translateUi(uiLanguage, "Onaya gönder") : translateUi(uiLanguage, "Submit")}
                            </Button>
                          )}
                          {brief.status === "IN_REVIEW" &&
                            canApprove &&
                            brief.created_by_legacy_user_id !== user?.id && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={reviewBrief.isPending}
                                  onClick={async()=>{const reason=await requestText(translateUi(uiLanguage, "Revision notes", "Revizyon notu"));
                                    if(reason?.trim())reviewBrief.mutate({id:brief.id,expectedVersion:brief.version,decision:"REJECT",reason:reason.trim()})}}
                                >
                                  {tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={reviewBrief.isPending}
                                  onClick={() =>
                                    reviewBrief.mutate({
                                      id: brief.id, expectedVersion:brief.version,
                                      decision: "APPROVE",
                                    })
                                  }
                                >
                                  {tr ? translateUi(uiLanguage, "Onayla") : translateUi(uiLanguage, "Approve")}
                                </Button>
                              </>
                            )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="creative"><Pager page={creativePage} set={setCreativePage} more={creatives.data?.more} tr={tr}/>
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="text-base">
                    {tr ? translateUi(uiLanguage, "AI içerik ve video stüdyosu") : translateUi(uiLanguage, "AI content and video studio")}
                  </CardTitle>
                  <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "Caption, görsel ve video üretimi ayrı maliyet onayından geçer. Üretilen çıktı yalnız taslak brief'e eklenir; içerik ve yayın maker-checker onaylarını atlayamaz.")
                      : translateUi(uiLanguage, "Caption, image and video generation has a separate spend approval. Output is attached only to a draft brief and cannot bypass content or publication maker-checker review.")}
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={() => setCreativeOpen(true)}
                  disabled={
                    !canManage ||
                    briefs.every((brief) => brief.status !== "DRAFT")
                  }
                >
                  <WandSparkles className="mr-2 size-4" />
                  {tr ? translateUi(uiLanguage, "Üretim isteği") : translateUi(uiLanguage, "Generation request")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {creatives.data?.creativeGate.enabled !== true && (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  {tr
                    ? translateUi(uiLanguage, "Harici AI üretimi güvenlik kapısında kapalıdır ({value0}). İstek ve onay kuyruğu kullanılabilir; dış maliyet oluşmaz.", undefined, { value0: String(creatives.data?.creativeGate.reason ?? context.data?.creativeGate?.reason ?? "SOCIAL_CREATIVE_WORKER_DISABLED") })
                    : translateUi(uiLanguage, "External AI generation is safety-gated ({value0}). Requests and approvals remain available without external spend.", undefined, { value0: String(creatives.data?.creativeGate.reason ?? context.data?.creativeGate?.reason ?? "SOCIAL_CREATIVE_WORKER_DISABLED") })}
                </div>
              )}
              {creatives.isError ? <div role="alert">{translateUi(uiLanguage,"Could not load this list.","Liste yüklenemedi.")} <Button variant="link" onClick={()=>void creatives.refetch()}>{translateUi(uiLanguage,"Retry","Tekrar dene")}</Button></div>
              : creatives.isPending ? <p role="status">…</p> : (creatives.data?.data ?? []).length === 0 ? (
                <div className="py-12 text-center">
                  <WandSparkles className="mx-auto size-8 text-muted-foreground" />
                  <p className="mt-3 text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "Henüz AI üretim isteği yok. Önce bir taslak brief oluşturun.")
                      : translateUi(uiLanguage, "No AI generation requests yet. Create a draft brief first.")}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {creatives.data!.data.map((creative) => (
                    <div key={creative.id} className="rounded-xl border p-4">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{creative.brief_title}</p>
                            <Badge className={`border-0 ${statusTone(creative.status)}`}>
                              {creative.status}
                            </Badge>
                            <Badge variant="outline">{creative.output_kind}</Badge>
                            <Badge variant="outline">{creative.provider}</Badge>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">
                            {creative.prompt}
                          </p>
                          <p className="mt-2 text-xs text-muted-foreground">
                            {creative.locale} · {creative.integration_key}
                            {creative.resolved_model
                              ? ` · ${creative.resolved_model}`
                              : creative.model
                                ? ` · ${creative.model}`
                                : ""}
                            {` · ${translateUi(uiLanguage, "calls", "çağrı")} ${creative.attempt_count}/120`}
                            {` · ${translateUi(uiLanguage, "failures", "hata")} ${creative.failure_count}/${creative.max_attempts}`}
                            {` · ${translateUi(uiLanguage, "cap", "tavan")} ${creative.max_cost_minor} ${creative.currency_code}`}
                          </p>
                          {creative.usage?.estimatedCostMinor !== undefined && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {tr ? translateUi(uiLanguage, "Kaydedilen maliyet") : translateUi(uiLanguage, "Recorded cost")}: {creative.usage.estimatedCostMinor}{" "}
                              {String(creative.usage.currencyCode ?? creative.currency_code)}
                            </p>
                          )}
                          {creative.result_caption && (
                            <div className="mt-3 rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap">
                              {creative.result_caption}
                            </div>
                          )}
                          {creative.generated_asset_id && (
                            <Button variant="link" asChild className="mt-2 h-auto px-0">
                              <a
                                href={`/api/social/media/${creative.generated_asset_id}/content`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {tr ? translateUi(uiLanguage, "Üretilen medyayı aç") : translateUi(uiLanguage, "Open generated media")}
                                <ExternalLink className="ml-2 size-3" />
                              </a>
                            </Button>
                          )}
                          {creative.status==="GENERATED"&&<div className="mt-2 flex items-center gap-2 text-xs">
                          <span>{translateUi(uiLanguage, "Source", "Kaynak")} v{creative.source_version??"—"} → v{creative.current_version}</span>
                          {canManage&&briefs.some(b=>b.id===creative.brief_id&&b.created_by_legacy_user_id===user?.id&&["DRAFT","REJECTED"].includes(b.status))&&
                            <Button size="sm" variant="outline" disabled={revise.isPending}
                              onClick={async()=>{
                                const older = creative.source_version !== creative.current_version;
                                if (older && !await confirmAction(translateUi(uiLanguage,
                                  "This alternative uses an older or unknown draft. Replace the current text or media in a new version?",
                                  "Bu alternatif eski veya sürümü bilinmeyen bir taslağa ait. Mevcut metin ya da medya yeni bir sürümde değiştirilsin mi?"
                                ))) return;
                                revise.mutate({id:creative.brief_id,expectedVersion:creative.current_version,
                                  alternativeId:creative.id,confirmOlderSource:older ? true : undefined});
                              }}>
                              {creative.output_kind==="CAPTION"?(translateUi(uiLanguage, "Use this caption", "Bu metni seç")):(translateUi(uiLanguage, "Replace media with this version", "Medyayı bu sürümle değiştir"))}</Button>}
                        </div>}
                        {creative.last_error_code && (
                            <p className="mt-2 text-xs text-red-600">
                              {creative.last_error_code}
                            </p>
                          )}
                        </div>
                        {creative.status === "PENDING_APPROVAL" &&
                          canApprove &&
                          creative.created_by_legacy_user_id !== user?.id && (
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={reviewCreative.isPending}
                                onClick={async () => {
                                  const reason = await requestText(
                                    translateUi(uiLanguage, "Rejection reason", "Ret nedeni"),
                                    { actionLabel: translateUi(uiLanguage, "Reject", "Reddet") },
                                  );
                                  if (reason?.trim())
                                    reviewCreative.mutate({
                                      id: creative.id,
                                      decision: "REJECT",
                                      reason: reason.trim(),
                                    });
                                }}
                              >
                                {tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}
                              </Button>
                              <Button
                                size="sm"
                                disabled={reviewCreative.isPending}
                                onClick={() =>
                                  reviewCreative.mutate({
                                    id: creative.id,
                                    decision: "APPROVE",
                                  })
                                }
                              >
                                {tr ? translateUi(uiLanguage, "Maliyeti onayla") : translateUi(uiLanguage, "Approve spend")}
                              </Button>
                            </div>
                          )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="accounts">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base">
                    {tr ? translateUi(uiLanguage, "Çoklu sosyal hesap kaydı") : translateUi(uiLanguage, "Multi-account registry")}
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "Secret değerleri burada tutulmaz; mevcut entegrasyon kasasına yalnız anahtar referansı bağlanır.")
                      : translateUi(uiLanguage, "Secrets are never stored here; only a key reference to the existing integration vault is linked.")}
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={() => {
                    setLinkId(undefined);
                    setAccountForm({provider:"meta",accountKey:"",accountKind:"PROFILE",displayName:"",currencyCode:"",integrationKey:"",externalAccountRef:""});
                    setAccountOpen(true);
                  }}
                  disabled={!canManage}
                >
                  <Plus className="mr-2 size-4" />
                  {tr ? translateUi(uiLanguage, "Hesap") : translateUi(uiLanguage, "Account")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {accounts.isError ? <div role="alert">{translateUi(uiLanguage,"Could not load this list.","Liste yüklenemedi.")} <Button variant="link" onClick={()=>void accounts.refetch()}>{translateUi(uiLanguage,"Retry","Tekrar dene")}</Button></div>
              : accounts.isPending ? <p role="status">…</p> : (accounts.data?.data ?? []).length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {tr
                    ? translateUi(uiLanguage, "Kayıtlı sosyal hesap yok.")
                    : translateUi(uiLanguage, "No registered social accounts.")}
                </p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {accounts.data!.data.map((account) => (
                    <div key={account.id} className="rounded-xl border p-4">
                      <div className="flex items-start justify-between">
                        <div>
                          <p className="font-medium">{account.display_name}</p>
                          <p className="text-xs text-muted-foreground">
                            {account.provider} · {account.account_key}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {account.account_kind}
                            {account.currency_code
                              ? ` · ${account.currency_code}`
                              : ""}
                          </p>
                        </div>
                        <Badge
                          className={`border-0 ${account.integration_ready && !account.last_verification_error_code ? statusTone(account.status) : "bg-amber-100 text-amber-950"}`}
                        >
                          {account.status === "DISABLED" ? translateUi(uiLanguage,"Disabled","Kapalı")
                            : !account.integration_key ? translateUi(uiLanguage,"No integration linked","Entegrasyon seçilmedi")
                            : !account.integration_ready ? translateUi(uiLanguage,"Integration unavailable","Entegrasyon kullanılamıyor")
                            : account.status === "REAUTH_REQUIRED" ? translateUi(uiLanguage,"Reconnect","Yeniden bağlayın")
                            : account.last_verification_error_code ? translateUi(uiLanguage,"Last check failed","Son kontrol başarısız")
                            : account.status === "VERIFIED" ? translateUi(uiLanguage,"Verified","Doğrulandı")
                            : translateUi(uiLanguage,"Not verified","Doğrulanmadı")}
                        </Badge>
                      </div>
                      <p className="mt-3 text-xs text-muted-foreground">
                        {account.integration_key ||
                          (tr ? translateUi(uiLanguage, "Kasa referansı yok") : translateUi(uiLanguage, "No vault reference"))}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {tr ? translateUi(uiLanguage, "Son doğrulama") : translateUi(uiLanguage, "Last verification")}:{" "}
                        {date(account.last_verification_at)}
                      </p>
                      {account.last_verification_error_code && (
                        <p className="mt-1 text-xs text-red-600">
                          {account.last_verification_error_code}
                        </p>
                      )}
                      {canManage && !account.integration_key && account.status==="DISCONNECTED" && (
                        <Button className="mt-3" size="sm" variant="outline" onClick={()=>{
                          setLinkId(account.id);
                          setAccountForm({provider:account.provider,accountKey:account.account_key,accountKind:account.account_kind,
                            displayName:account.display_name,currencyCode:account.currency_code??"",integrationKey:"",externalAccountRef:""});
                          setAccountOpen(true);
                        }}>{translateUi(uiLanguage,"Link integration","Entegrasyon bağla")}</Button>
                      )}
                      {account.integration_key &&
                        account.status !== "DISABLED" && (
                          <Button
                            className="mt-3"
                            size="sm"
                            variant="outline"
                            disabled={
                              !canManage ||
                              verifyAccount.isPending ||
                              !account.integration_ready || !context.data?.workerScopeReady ||
                              !context.data.publisherConfigured || !context.data.providerConnectionGate?.enabled ||
                              !context.data.providerConnectionGate.allowedProviders.includes(account.provider)
                            }
                            onClick={() => verifyAccount.mutate(account.id)}
                          >
                            {verifyAccount.isPending ? (
                              <Loader2 className="mr-2 size-4 animate-spin" />
                            ) : (
                              <ShieldCheck className="mr-2 size-4" />
                            )}
                            {tr ? translateUi(uiLanguage, "Bağlantıyı doğrula") : translateUi(uiLanguage, "Verify connection")}
                          </Button>
                        )}
                    </div>
                  ))}
                </div>
              )}
              <p role="status" className="mt-4 text-sm text-muted-foreground">
                {!context.data?.publisherConfigured
                  ? translateUi(uiLanguage,"Publishing service configuration is incomplete.","Yayın servisi yapılandırması eksik.")
                  : translateUi(uiLanguage,"Service configured. Verify each account separately before use.","Servis yapılandırıldı. Her hesabı ayrıca doğrulayın.")}
              </p>
              {context.data?.providerConnectionGate?.enabled !== true && (
                <p className="mt-4 text-xs text-amber-700 dark:text-amber-300">
                  {tr
                    ? translateUi(uiLanguage, "Sağlayıcı bağlantı testi güvenlik kapısında kapalıdır ({value0}).", undefined, { value0: String(context.data?.providerConnectionGate?.reason ?? "SOCIAL_PROVIDER_CONNECTIVITY_DISABLED") })
                    : translateUi(uiLanguage, "Provider connection testing is safety-gated ({value0}).", undefined, { value0: String(context.data?.providerConnectionGate?.reason ?? "SOCIAL_PROVIDER_CONNECTIVITY_DISABLED") })}
                </p>
              )}
              <Button variant="link" asChild className="mt-4 px-0">
                <a href="/admin/settings">
                  {tr
                    ? translateUi(uiLanguage, "Entegrasyon bağlantılarını yönet")
                    : translateUi(uiLanguage, "Manage integration connections")}
                  <ExternalLink className="ml-2 size-3" />
                </a>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="publications"><Pager page={publicationPage} set={setPublicationPage} more={publications.data?.more} tr={tr}/>
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base">
                    {tr
                      ? translateUi(uiLanguage, "Onaylı yayın orkestrasyonu")
                      : translateUi(uiLanguage, "Approved publication orchestration")}
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "Her yayın ayrı onaylanır; retry ve dead-letter kayıtları diğer hesapların akışını durdurmaz.")
                      : translateUi(uiLanguage, "Every publication is approved separately; retries and dead letters do not block other accounts.")}
                  </p>
                </div>
                <Button
                  size="sm"
                  disabled={
                    !canManage ||
                    verifiedAccounts.length === 0 ||
                    briefCounts.APPROVED === 0
                  }
                  onClick={() => startPlan()}
                >
                  <Plus className="mr-2 size-4" />
                  {tr ? translateUi(uiLanguage, "Yayın taslağı") : translateUi(uiLanguage, "Publication draft")}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {accounts.isSuccess && verifiedAccounts.length === 0 && (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  {tr
                    ? translateUi(uiLanguage, "Yayın oluşturmak için en az bir hesabın bağlantı testiyle VERIFIED olması gerekir.")
                    : translateUi(uiLanguage, "At least one account must be VERIFIED by a connection test before creating a publication.")}
                </div>
              )}
              {publications.isError ? <div role="alert">{translateUi(uiLanguage,"Could not load this list.","Liste yüklenemedi.")} <Button variant="link" onClick={()=>void publications.refetch()}>{translateUi(uiLanguage,"Retry","Tekrar dene")}</Button></div>
              : publications.isPending ? <p role="status">…</p> : (publications.data?.data ?? []).length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  {tr
                    ? translateUi(uiLanguage, "Henüz yayın niyeti yok.")
                    : translateUi(uiLanguage, "No publication intents yet.")}
                </p>
              ) : (
                <div className="space-y-3">
                  {publications.data!.data.map((publication) => (
                    <div key={publication.id} className="rounded-xl border p-4">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{publication.title}</p>
                            <Badge
                              className={`border-0 ${statusTone(publication.status)}`}
                            >
                              {publication.status}
                            </Badge>
                            <Badge variant="outline">
                              {publication.provider}
                            </Badge>
                          </div>
                          <p className="mt-2 text-xs text-muted-foreground">
                            {publication.account_name} ·{" "}
                            {date(publication.scheduled_for)} ·{" "}
                            {tr ? translateUi(uiLanguage, "deneme") : translateUi(uiLanguage, "attempt")}{" "}
                            {publication.attempt_count}/
                            {publication.max_attempts}
                          </p>
                          <p className="text-xs">{publication.channel} {publication.copy_locale} · {new Date(publication.scheduled_for).toLocaleString(uiLanguage,{timeZone:publication.time_zone})} {publication.time_zone}</p>
                        {publication.tracking_key&&<code className="break-all text-xs">utm_content={publication.tracking_key}</code>}
                        {canManage&&publication.created_by_legacy_user_id===user?.id&&publication.attempt_count===0&&["DRAFT","PENDING_APPROVAL","APPROVED","QUEUED"].includes(publication.status)&&<Button variant="link" size="sm" onClick={()=>startPlan(publication)}>{translateUi(uiLanguage, "Reschedule", "Yeniden planla")}</Button>}
                        {publication.delivery_blocked && <p className="text-amber-700">{translateUi(uiLanguage, "On hold until prior non-delivery is confirmed.", "Önceki yayının teslim edilmediği doğrulanana kadar beklemede.")}</p>}
                        {publication.reconciliation?<p className="font-semibold">{translateUi(uiLanguage, "Manual evidence", "Manuel kontrol")} · {publication.reconciliation.outcome}</p>:
                          publication.status==="DEAD_LETTER"&&/^(RECONCILE|WORKER_LEASE_EXPIRED)/.test(publication.last_error_code??"")&&
                          <div className="my-3 rounded-lg border border-amber-300 p-2 text-sm">
                          <p>{translateUi(uiLanguage, "Check the provider record. Automatic retries stopped.", "Sağlayıcı kaydını kontrol edin. Otomatik tekrar durdu.")}</p>
                          <code>{publication.id}</code>
                          {canApprove&&publication.created_by_legacy_user_id!==user?.id&&["DELIVERED","NOT_DELIVERED"].map(outcome=>
                            <Button size="sm" variant="outline" key={outcome} disabled={reconcile.isPending} onClick={async()=>{
                              const evidence=await requestText((translateUi(uiLanguage, "Provider evidence reference", "Sağlayıcı kanıt referansı"))+" · "+outcome);
                              if(evidence?.trim())reconcile.mutate({id:publication.id,outcome,evidence});
                            }}>{outcome}</Button>)}</div>}
                        <SocialPreview item={publication} label={publication.account_name+" · "+(publication.channel??publication.provider)} tr={tr} when={publication.scheduled_for} open={publication.status==="PENDING_APPROVAL"}/>
                        {publication.last_error_code && (
                            <p className="mt-1 text-xs text-red-600">
                              {publication.last_error_code}
                            </p>
                          )}
                        </div>
                        <div className="flex gap-2">
                          {publication.status === "DRAFT" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                !canManage || submitPublication.isPending
                              }
                              onClick={() =>
                                submitPublication.mutate(publication.id)
                              }
                            >
                              {tr
                                ? translateUi(uiLanguage, "Yayın onayına gönder")
                                : translateUi(uiLanguage, "Submit publication")}
                            </Button>
                          )}
                          {publication.status === "PENDING_APPROVAL" &&
                            canApprove &&
                            publication.created_by_legacy_user_id !==
                              user?.id && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={reviewPublication.isPending}
                                  onClick={() =>
                                    reviewPublication.mutate({
                                      id: publication.id,
                                      decision: "REJECT",
                                    })
                                  }
                                >
                                  {tr ? translateUi(uiLanguage, "Reddet") : translateUi(uiLanguage, "Reject")}
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={reviewPublication.isPending}
                                  onClick={() =>
                                    reviewPublication.mutate({
                                      id: publication.id,
                                      decision: "APPROVE",
                                    })
                                  }
                                >
                                  {tr ? translateUi(uiLanguage, "Yayını onayla") : translateUi(uiLanguage, "Approve publication")}
                                </Button>
                              </>
                            )}
                          {[
                            "DRAFT",
                            "PENDING_APPROVAL",
                            "APPROVED",
                            "QUEUED",
                            "FAILED",
                          ].includes(publication.status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={
                                !canManage || cancelPublication.isPending
                              }
                              onClick={() =>
                                cancelPublication.mutate(publication.id)
                              }
                            >
                              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="performance">{periodFields}
          {performance.isError&&<p role="alert">{translateUi(uiLanguage, "Report unavailable. Check the date range.", "Rapor alınamadı. Tarihleri kontrol edin.")}</p>}
          <p className="mb-3 text-sm">{translateUi(uiLanguage, "Latest readings by period end for posts published in this range. Reach is summed across posts.", "Dönemde yayımlanan içeriklerin dönem sonundaki son ölçümü. Erişim, yayınların toplamıdır.")} · {performanceTotals.observed??"—"}/{performanceTotals.total??"—"}</p>
          {performanceTotals.oldest_observation && performanceTotals.newest_observation &&
            <p className="mb-3 text-xs text-muted-foreground">
              {translateUi(uiLanguage,"Measurement times","Ölçüm zamanları")} · UTC ·{" "}
              {[...new Set([performanceTotals.oldest_observation, performanceTotals.newest_observation])]
                .map(value=>new Date(value).toLocaleString(uiLanguage,{timeZone:"UTC"})).join(" – ")}
            </p>}
          <Pager tr={tr} page={perfPage} set={perfSet} more={performance.data?.more}/>
          <Card>
            <CardHeader>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="text-base">
                    {tr
                      ? translateUi(uiLanguage, "Doğrulanmış yayın performansı")
                      : translateUi(uiLanguage, "Verified publication performance")}
                  </CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {tr
                      ? translateUi(uiLanguage, "Her kart yalnız sağlayıcı receipt'ine bağlı en güncel snapshot'ı kullanır.")
                      : translateUi(uiLanguage, "Each card uses only the latest snapshot bound to a provider receipt.")}
                  </p>
                </div>
                <Badge
                  variant={
                    performance.data?.performanceWorkerEnabled
                      ? "default"
                      : "outline"
                  }
                >
                  {performance.data?.performanceWorkerEnabled
                    ? tr
                      ? translateUi(uiLanguage, "Toplayıcı aktif")
                      : translateUi(uiLanguage, "Collector active")
                    : tr
                      ? translateUi(uiLanguage, "Toplayıcı kapalı")
                      : translateUi(uiLanguage, "Collector disabled")}
                </Badge>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                {[
                  [
                    translateUi(uiLanguage, "Impressions", "Gösterim"),
                    performanceTotals.impressions,
                  ],
                  [translateUi(uiLanguage, "Reach", "Erişim"), performanceTotals.reach],
                  [
                    translateUi(uiLanguage, "Engagements", "Etkileşim"),
                    performanceTotals.engagements,
                  ],
                  [translateUi(uiLanguage, "Clicks", "Tıklama"), performanceTotals.clicks],
                  [
                    translateUi(uiLanguage, "Conversions", "Dönüşüm"),
                    performanceTotals.conversions,
                  ],
                  [translateUi(uiLanguage, "Leads", "Lead"), performanceTotals.leads],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-xl border p-4">
                    <p className="text-xs text-muted-foreground">{label}</p>
                    <p className="mt-2 text-2xl font-semibold">
                      {metric(value)}
                    </p>
                  </div>
                ))}
              </div>
              {performance.isError?null:performance.isPending?<p role="status">…</p>:(performance.data?.data ?? []).length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
                  {tr
                    ? translateUi(uiLanguage, "Henüz receipt-bound performans snapshot'ı yok; oran veya ROI uydurulmuyor.")
                    : translateUi(uiLanguage, "There is no receipt-bound performance snapshot yet; no rates or ROI are fabricated.")}
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  {performance.data!.data.map((item) => (
                    <div
                      key={item.publication_id}
                      className="flex flex-col gap-3 rounded-xl border p-4 lg:flex-row lg:items-center"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{item.title}</p>
                          <Badge variant="outline">{item.provider}</Badge>
                          <Badge
                            className={`border-0 ${statusTone(item.sync_status ?? "PENDING")}`}
                          >
                            {item.sync_status ?? "PENDING"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {item.account_name} · {tr ? translateUi(uiLanguage, "Gözlem") : translateUi(uiLanguage, "Observed")}:{" "}
                          {date(item.observed_at)}
                        </p>
                        <p className="mt-2 text-xs text-muted-foreground">
                          {tr ? translateUi(uiLanguage, "Gösterim") : translateUi(uiLanguage, "Impressions")}:{" "}
                          {metric(item.metrics?.impressions)} ·{" "}
                          {tr ? translateUi(uiLanguage, "Etkileşim") : translateUi(uiLanguage, "Engagements")}:{" "}
                          {metric(item.metrics?.engagements)} ·{" "}
                          {tr ? translateUi(uiLanguage, "Tıklama") : translateUi(uiLanguage, "Clicks")}:{" "}
                          {metric(item.metrics?.clicks)} ·{" "}
                          {tr ? translateUi(uiLanguage, "Lead") : translateUi(uiLanguage, "Leads")}: {metric(item.metrics?.leads)}
                        </p>
                        {item.last_error_code && (
                          <p className="mt-1 text-xs text-red-600">
                            {item.last_error_code}
                          </p>
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          !canManage ||
                          requestPerformanceSync.isPending ||
                          item.sync_status === "RUNNING"
                        }
                        onClick={() =>
                          requestPerformanceSync.mutate(item.publication_id)
                        }
                      >
                        {requestPerformanceSync.isPending && (
                          <Loader2 className="mr-2 size-4 animate-spin" />
                        )}
                        {tr ? translateUi(uiLanguage, "Yenilemeyi sırala") : translateUi(uiLanguage, "Queue refresh")}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              {performance.data?.providerConnectionGate.enabled !== true && (
                <p className="mt-4 text-xs text-amber-700 dark:text-amber-300">
                  {tr
                    ? translateUi(uiLanguage, "Gerçek metrik toplama güvenlik kapısında kapalıdır ({value0}).", undefined, { value0: String(performance.data?.providerConnectionGate.reason ?? "SOCIAL_PROVIDER_CONNECTIVITY_DISABLED") })
                    : translateUi(uiLanguage, "Real metric collection is safety-gated ({value0}).", undefined, { value0: String(performance.data?.providerConnectionGate.reason ?? "SOCIAL_PROVIDER_CONNECTIVITY_DISABLED") })}
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="attribution">{periodFields}
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="text-base">
                      {tr
                        ? translateUi(uiLanguage, "Sosyal medya → CRM sonuçları")
                        : translateUi(uiLanguage, "Social media → CRM outcomes")}
                    </CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {tr
                        ? translateUi(uiLanguage, "Provider metriklerini, sistem tarafından üretilen değişmez takip anahtarıyla CRM lead ve başvurularından ayrı gösterir.")
                        : translateUi(uiLanguage, "Shows provider metrics separately from CRM leads and applications matched through an immutable system tracking key.")}
                    </p>
                  </div>
                  <Badge variant="outline">
                    {attribution.data
                      ? `${attribution.data.period.from} → ${attribution.data.period.to}`
                      : tr
                        ? translateUi(uiLanguage, "Son 30 gün")
                        : translateUi(uiLanguage, "Last 30 days")}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                {attribution.isLoading ? (
                  <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
                    <Loader2 className="mr-2 size-4 animate-spin" />
                    {tr ? translateUi(uiLanguage, "Katkı modeli hesaplanıyor") : translateUi(uiLanguage, "Calculating attribution")}
                  </div>
                ) : attribution.isError ? (
                  <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                    {tr
                      ? translateUi(uiLanguage, "CRM katkı görünümü yüklenemedi.")
                      : translateUi(uiLanguage, "CRM attribution view could not be loaded.")}
                  </div>
                ) : (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                      {[
                        [
                          translateUi(uiLanguage, "Tracked leads", "Takipli lead"),
                          attribution.data?.summary.tracked_leads ?? 0,
                        ],
                        [
                          translateUi(uiLanguage, "Converted students", "Öğrenciye dönüşen"),
                          attribution.data?.summary.converted_students ?? 0,
                        ],
                        [
                          translateUi(uiLanguage, "CRM applications", "CRM başvurusu"),
                          attribution.data?.summary.applications ?? 0,
                        ],
                        [
                          translateUi(uiLanguage, "Lead conversion", "Lead dönüşümü"),
                          `${
                            attribution.data?.summary.tracked_leads
                              ? Math.round(
                                  ((attribution.data?.summary.converted_students ?? 0) /
                                    attribution.data.summary.tracked_leads) *
                                    1000,
                                ) / 10
                              : 0
                          }%`,
                        ],
                        [
                          translateUi(uiLanguage, "Provider clicks", "Provider tıklaması"),
                          metric(attribution.data?.providerMetrics.provider_clicks),
                        ],
                        [
                          translateUi(uiLanguage, "Provider leads", "Provider lead"),
                          metric(attribution.data?.providerMetrics.provider_leads),
                        ],
                      ].map(([label, value]) => (
                        <div key={String(label)} className="rounded-xl border p-4">
                          <p className="text-xs text-muted-foreground">{label}</p>
                          <p className="mt-1 text-xl font-semibold">{value}</p>
                        </div>
                      ))}
                    </div>

                    {(attribution.data?.spendByCurrency.length ?? 0) > 0 && (
                      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border p-3">
                        <span className="text-sm font-medium">
                          {tr ? translateUi(uiLanguage, "Onaylı dönem harcaması · kampanya günü") : translateUi(uiLanguage, "Reviewed spend · campaign days")}
                        </span>
                        {attribution.data!.spendByCurrency.map((item) => (
                          <Badge key={item.currency_code} variant="outline">
                            {spendAmount(item.currency_code,item.spend_minor)} · {item.days}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>

            {attribution.data&&<Outcomes tr={tr} group={group} select={key=>{selectGroup(key);groupsSet(0)}} page={groupsPage} set={groupsSet} more={attribution.data.moreGroups} rows={attribution.data.groups}/>}
            <Pager tr={tr} page={crmPage} set={crmSet} more={attribution.data?.more}/>
            <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    {tr ? translateUi(uiLanguage, "İçerik bazında gerçek sonuç") : translateUi(uiLanguage, "Actual outcome by content")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {(attribution.data?.briefs ?? []).length === 0 ? (
                    <p className="py-10 text-center text-sm text-muted-foreground">
                      {tr
                        ? translateUi(uiLanguage, "Bu dönemde takip anahtarıyla eşleşen CRM sonucu yok.")
                        : translateUi(uiLanguage, "No CRM outcome matched a tracking key in this period.")}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {attribution.data!.briefs.map((brief) => (
                        <div key={brief.brief_id} className="rounded-xl border p-4">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0">
                              <p className="font-medium">{brief.title}</p>
                              <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                                {brief.tracking_key}
                              </p>
                            </div>
                            {brief.campaign_key && (
                              <Badge variant="outline">{brief.campaign_key}</Badge>
                            )}
                          </div>
                          <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
                            <div className="rounded-lg bg-muted/60 p-2">
                              <p className="font-semibold">{brief.tracked_leads}</p>
                              <p className="text-[11px] text-muted-foreground">{translateUi(uiLanguage, "Lead")}</p>
                            </div>
                            <div className="rounded-lg bg-muted/60 p-2">
                              <p className="font-semibold">
                                {brief.converted_students}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                {tr ? translateUi(uiLanguage, "Öğrenci") : translateUi(uiLanguage, "Student")}
                              </p>
                            </div>
                            <div className="rounded-lg bg-muted/60 p-2">
                              <p className="font-semibold">{brief.applications}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {tr ? translateUi(uiLanguage, "Başvuru") : translateUi(uiLanguage, "Application")}
                              </p>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    {tr ? translateUi(uiLanguage, "Başvuru aşamaları") : translateUi(uiLanguage, "Application stages")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {(attribution.data?.applicationStages ?? []).length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">—</p>
                  ) : (
                    <div className="space-y-2">
                      {attribution.data!.applicationStages.map((stage) => (
                        <div
                          key={stage.application_stage}
                          className="flex items-center justify-between rounded-lg border px-3 py-2"
                        >
                          <span className="text-sm">{stage.application_stage}</span>
                          <Badge variant="outline">{stage.count}</Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" />
              <span>
                {tr
                  ? translateUi(uiLanguage, "CRM sayıları first-touch takip anahtarından üretilir; provider'ın bildirdiği lead/conversion değerleriyle birleştirilmez ve farklar gizlenmez.")
                  : translateUi(uiLanguage, "CRM counts use first-touch tracking keys; they are not merged with provider-reported lead/conversion values, so discrepancies stay visible.")}
              </span>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="advertising">
          <SocialAdvertisingPanel key={scope} scope={scope}
            tr={tr}
            canManage={canManage}
            canApprove={canApprove}
            userId={user?.id ?? 0}
            accounts={accounts.data?.data ?? []}
            briefs={overview.data?.briefs ?? []}
          />
        </TabsContent>
      </Tabs>

      <Dialog open={creativeOpen} onOpenChange={setCreativeOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "AI üretim isteği") : translateUi(uiLanguage, "AI generation request")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label>{tr ? translateUi(uiLanguage, "Taslak brief") : translateUi(uiLanguage, "Draft brief")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={creativeForm.briefId}
                onChange={(event) => {
                  const selected = briefs.find(
                    (brief) => brief.id === event.target.value,
                  );
                  setCreativeForm({
                    ...creativeForm,
                    briefId: event.target.value,
                    locale: selected?.locales[0] ?? creativeForm.locale,
                  });
                }}
              >
                <option value="">—</option>
                {briefs
                  .filter(
                    (brief) =>
                      brief.status === "DRAFT" &&
                      (creativeForm.outputKind === "CAPTION" ||
                        (creativeForm.outputKind === "IMAGE" &&
                          !["REEL", "VIDEO"].includes(brief.content_kind)) ||
                        (creativeForm.outputKind === "VIDEO" &&
                          brief.content_kind !== "ARTICLE")),
                  )
                  .map((brief) => (
                    <option key={brief.id} value={brief.id}>
                      {brief.title} · {brief.content_kind}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Çıktı türü") : translateUi(uiLanguage, "Output kind")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={creativeForm.outputKind}
                onChange={(event) =>
                  setCreativeForm({
                    ...creativeForm,
                    briefId: "",
                    outputKind: event.target
                      .value as typeof creativeForm.outputKind,
                  })
                }
              >
                <option value="CAPTION">{translateUi(uiLanguage, "Caption / copy")}</option>
                <option value="IMAGE">{translateUi(uiLanguage, "Image")}</option>
                <option value="VIDEO">{translateUi(uiLanguage, "Video")}</option>
              </select>
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Dil") : translateUi(uiLanguage, "Locale")}</Label>
              <Input
                className="mt-1"
                value={creativeForm.locale}
                onChange={(event) =>
                  setCreativeForm({
                    ...creativeForm,
                    locale: event.target.value,
                  })
                }
              />
            </div>
            <div>
              <Label>{translateUi(uiLanguage, "Provider")}</Label>
              <Input
                className="mt-1"
                placeholder={translateUi(uiLanguage, "anthropic / openai / runway")}
                value={creativeForm.provider}
                onChange={(event) =>
                  setCreativeForm({
                    ...creativeForm,
                    provider: event.target.value.toLowerCase(),
                  })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Entegrasyon kasa anahtarı") : translateUi(uiLanguage, "Integration vault key")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={creativeForm.integrationKey}
                onChange={(event) =>
                  setCreativeForm({
                    ...creativeForm,
                    integrationKey: event.target.value,
                  })
                }
              >
                <option value="">—</option>
                {(creativeIntegrations.data?.data ?? [])
                  .filter(
                    (item) =>
                      item.category.toLowerCase() === "ai" ||
                      ["openai", "claude", "anthropic", "runway"].includes(
                        item.key,
                      ) ||
                      item.key.startsWith("claude:") ||
                      item.key.startsWith("anthropic:"),
                  )
                  .map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.name} ({item.key})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Model (isteğe bağlı)") : translateUi(uiLanguage, "Model (optional)")}</Label>
              <Input
                className="mt-1"
                value={creativeForm.model}
                onChange={(event) =>
                  setCreativeForm({ ...creativeForm, model: event.target.value })
                }
              />
            </div>
            {creativeForm.outputKind !== "CAPTION" && (
              <div>
                <Label>{tr ? translateUi(uiLanguage, "En-boy oranı") : translateUi(uiLanguage, "Aspect ratio")}</Label>
                <select
                  className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                  value={creativeForm.aspectRatio}
                  onChange={(event) =>
                    setCreativeForm({
                      ...creativeForm,
                      aspectRatio: event.target
                        .value as typeof creativeForm.aspectRatio,
                    })
                  }
                >
                  {(["1:1", "4:5", "9:16", "16:9"] as const).map(
                    (ratio) => (
                      <option key={ratio}>{ratio}</option>
                    ),
                  )}
                </select>
              </div>
            )}
            {creativeForm.outputKind === "VIDEO" && (
              <div>
                <Label>{tr ? translateUi(uiLanguage, "Süre (saniye)") : translateUi(uiLanguage, "Duration (seconds)")}</Label>
                <Input
                  className="mt-1"
                  type="number"
                  min={1}
                  max={60}
                  value={creativeForm.durationSeconds}
                  onChange={(event) =>
                    setCreativeForm({
                      ...creativeForm,
                      durationSeconds: Math.max(
                        1,
                        Math.min(60, Number(event.target.value) || 1),
                      ),
                    })
                  }
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <Label>{translateUi(uiLanguage, "Prompt")}</Label>
              <Textarea
                className="mt-1 min-h-32"
                maxLength={12_000}
                value={creativeForm.prompt}
                onChange={(event) =>
                  setCreativeForm({ ...creativeForm, prompt: event.target.value })
                }
              />
            </div>
            {creativeForm.outputKind !== "CAPTION" && (
              <div className="sm:col-span-2">
                <Label>{tr ? translateUi(uiLanguage, "Negatif prompt") : translateUi(uiLanguage, "Negative prompt")}</Label>
                <Textarea
                  className="mt-1"
                  maxLength={4_000}
                  value={creativeForm.negativePrompt}
                  onChange={(event) =>
                    setCreativeForm({
                      ...creativeForm,
                      negativePrompt: event.target.value,
                    })
                  }
                />
              </div>
            )}
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Azami hata denemesi") : translateUi(uiLanguage, "Maximum failure attempts")}</Label>
              <Input
                className="mt-1"
                type="number"
                min={1}
                max={5}
                value={creativeForm.maxAttempts}
                onChange={(event) =>
                  setCreativeForm({
                    ...creativeForm,
                    maxAttempts: Math.max(
                      1,
                      Math.min(5, Number(event.target.value) || 1),
                    ),
                  })
                }
              />
            </div>
            <div className="grid grid-cols-[1fr_96px] gap-2">
              <div>
                <Label>
                  {tr ? translateUi(uiLanguage, "Maliyet tavanı (minor birim)") : translateUi(uiLanguage, "Cost cap (minor unit)")}
                </Label>
                <Input
                  className="mt-1"
                  type="number"
                  min={1}
                  max={100_000_000}
                  value={creativeForm.maxCostMinor}
                  onChange={(event) =>
                    setCreativeForm({
                      ...creativeForm,
                      maxCostMinor: Math.max(
                        1,
                        Math.min(100_000_000, Number(event.target.value) || 1),
                      ),
                    })
                  }
                />
              </div>
              <div>
                <Label>{tr ? translateUi(uiLanguage, "Para") : translateUi(uiLanguage, "Currency")}</Label>
                <Input
                  className="mt-1 uppercase"
                  maxLength={3}
                  value={creativeForm.currencyCode}
                  onChange={(event) =>
                    setCreativeForm({
                      ...creativeForm,
                      currencyCode: event.target.value.toUpperCase(),
                    })
                  }
                />
              </div>
            </div>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
              {tr
                ? translateUi(uiLanguage, "Bu onay yalnız AI maliyetini açar. Çıktı taslakta kalır ve ayrıca içerik/yayın onayı ister.")
                : translateUi(uiLanguage, "This approval authorizes only AI spend. Output remains a draft and still needs content and publication approval.")}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreativeOpen(false)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createCreative.isPending ||
                !creativeForm.briefId ||
                !creativeForm.provider ||
                !creativeForm.integrationKey ||
                !creativeForm.prompt.trim() ||
                creativeForm.currencyCode.length !== 3
              }
              onClick={() => createCreative.mutate()}
            >
              {createCreative.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {tr ? translateUi(uiLanguage, "Onaya gönder") : translateUi(uiLanguage, "Submit for approval")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={planActive} onOpenChange={open=>{if (!createPublication.isPending) setPublicationOpen(open)}}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "Yeni yayın taslağı") : translateUi(uiLanguage, "New publication draft")}
            </DialogTitle>
          </DialogHeader>
          <fieldset disabled={createPublication.isPending} className="min-w-0 space-y-4 py-2">
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Onaylı içerik") : translateUi(uiLanguage, "Approved content")}</Label>

                {replacement?<p>{replacement.title} · {replacement.account_name} · {translateUi(uiLanguage, "This replaces the schedule and requires fresh approval.", "Eski plan iptal edilip yeni onay istenecek.")}</p>:<>
                <Pager page={briefPage} set={n=>{choose({});setPublicationForm({...publicationForm,briefId:""});setBriefPage(n)}} more={overview.data?.moreBriefs} tr={tr}/>
                <select className="mt-1 h-9 w-full rounded-lg border bg-background px-2" aria-label={translateUi(uiLanguage, "Approved content", "Onaylı içerik")} value={publicationForm.briefId} onChange={e=>{choose({});setPublicationForm({...publicationForm,briefId:e.target.value})}}>
                  <option value="">—</option>{briefs.filter(b=>b.status==="APPROVED"&&b.content_kind!=="AD_CREATIVE").map(b=><option key={b.id} value={b.id}>{b.title}</option>)}
                </select></>}
              </div>
              {publicationForm.briefId&&<fieldset className="min-w-0 space-y-2">
                <legend className="text-sm font-semibold">{translateUi(uiLanguage, "Accounts", "Hesaplar")} · {Object.keys(targets).length}/20</legend>
                {selectionChanged && <p role="status" className="text-sm text-amber-700">{translateUi(uiLanguage,"Account or caption changed. Review the remaining selection.","Hesap veya metin değişti. Kalan seçimleri kontrol edin.")}</p>}
                {eligible.isError ? <div role="alert">{translateUi(uiLanguage,"Could not check accounts.","Hesaplar kontrol edilemedi.")}
                  <Button type="button" variant="link" onClick={()=>void eligible.refetch()}>{translateUi(uiLanguage, "Retry", "Tekrar dene")}</Button></div>
                  : !targetsReady ? <p role="status">{translateUi(uiLanguage,"Checking accounts…","Hesaplar kontrol ediliyor…")}</p>
                  : !available.length ? <p>{translateUi(uiLanguage,"No eligible accounts","Uygun hesap yok")}</p> : null}
                {available.map(a=>
                <label className="block rounded-lg border p-3 text-sm [overflow-wrap:anywhere]" key={a.accountId+":"+a.channel+":"+(a.locale??"")}>
                  <input type="checkbox" className="me-2" checked={targets[a.accountId]?.channel===a.channel && targets[a.accountId]?.locale===a.locale}
                   disabled={!targets[a.accountId]&&Object.keys(targets).length>=20}
                   onChange={e=>{const t={...targets};if(e.target.checked)t[a.accountId]=a;else delete t[a.accountId];choose(t)}}/>
                  {a.name} · {a.channel} {a.locale ?? (available.some(t=>t.accountId===a.accountId && t.channel===a.channel && t.locale) ? translateUi(uiLanguage,"Default","Varsayılan") : "")}
                  {targets[a.accountId]?.channel===a.channel&&targets[a.accountId]?.locale===a.locale&&<span className="mt-2 block whitespace-pre-wrap text-muted-foreground">{a.caption}</span>}
                </label>)}
              </fieldset>}
              <Zone tr={tr} zone={zone} change={setZone}/>
              {publicationForm.scheduledFor&&!scheduled&&<p role="alert">{translateUi(uiLanguage, "Ambiguous or invalid local time. Choose a different time.", "Bu saat belirsiz veya geçersiz. Başka bir saat seçin.")}</p>}
              <div>
              <Label>
                {tr ? translateUi(uiLanguage, "Planlanan yayın zamanı") : translateUi(uiLanguage, "Scheduled publication time")}
              </Label>
              <Input
                type="datetime-local"
                className="mt-1"
                value={publicationForm.scheduledFor}
                onChange={(event) =>
                  setPublicationForm({
                    ...publicationForm,
                    scheduledFor: event.target.value,
                  })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Azami deneme") : translateUi(uiLanguage, "Maximum attempts")}</Label>
              <Input
                type="number"
                min={1}
                max={12}
                className="mt-1"
                value={publicationForm.maxAttempts}
                onChange={(event) =>
                  setPublicationForm({
                    ...publicationForm,
                    maxAttempts: Math.max(
                      1,
                      Math.min(12, Number(event.target.value) || 1),
                    ),
                  })
                }
              />
            </div>
          </fieldset>
          <DialogFooter>
            <Button variant="outline" disabled={createPublication.isPending} onClick={() => setPublicationOpen(false)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createPublication.isPending ||
                !publicationForm.briefId ||
                !scheduled || !selectionValid
              }
              onClick={() => createPublication.mutate()}
            >
              {createPublication.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {tr ? translateUi(uiLanguage, "Taslak oluştur") : translateUi(uiLanguage, "Create draft")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={briefOpen} onOpenChange={setBriefOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {tr ? translateUi(uiLanguage, "Yeni içerik brief'i") : translateUi(uiLanguage, "New content brief")}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4 py-2 sm:grid-cols-2">
            <SocialCatalogPlan v={catalog} set={setCatalog} scope={scope} tr={tr} fill={(locales,title,caption)=>setBriefForm({...briefForm,locales,title,caption})}/>
            {["VIDEO","REEL"].includes(briefForm.contentKind)&&<details className="sm:col-span-2 rounded-lg border p-3">
             <summary className="cursor-pointer font-semibold">HeyGen · {translateUi(uiLanguage, "Video plan", "Video planı")}</summary>
             <p className="my-2 text-sm">{translateUi(uiLanguage, "Integration unavailable. This plan will not generate video.", "Bağlantı kapalı. Bu plan üretim başlatmaz.")}</p>
             <div className="grid gap-2 sm:grid-cols-2">
              <Input placeholder="Avatar ID" value={avatar.avatarId} onChange={e=>setAvatar({...avatar,avatarId:e.target.value})}/>
              <Input placeholder="Voice ID" value={avatar.voiceId} onChange={e=>setAvatar({...avatar,voiceId:e.target.value})}/>
              <textarea className="rounded-md border p-2 sm:col-span-2" maxLength={5000} placeholder={translateUi(uiLanguage, "Script", "Senaryo")} value={avatar.script} onChange={e=>setAvatar({...avatar,script:e.target.value})}/>
              <select value={avatar.aspectRatio} onChange={e=>setAvatar({...avatar,aspectRatio:e.target.value})}><option>9:16</option><option>16:9</option></select>
             </div></details>}
            <div className="sm:col-span-2">
              <Label>{tr ? translateUi(uiLanguage, "Başlık") : translateUi(uiLanguage, "Title")}</Label>
              <Input
                className="mt-1"
                value={briefForm.title}
                onChange={(event) =>
                  setBriefForm({ ...briefForm, title: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Hedef") : translateUi(uiLanguage, "Objective")}</Label>
              <Textarea
                className="mt-1"
                value={briefForm.objective}
                onChange={(event) =>
                  setBriefForm({ ...briefForm, objective: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Hedef kitle") : translateUi(uiLanguage, "Audience")}</Label>
              <Textarea
                className="mt-1"
                value={briefForm.audience}
                onChange={(event) =>
                  setBriefForm({ ...briefForm, audience: event.target.value })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "İçerik türü") : translateUi(uiLanguage, "Content kind")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={briefForm.contentKind}
                onChange={(event) =>
                  setBriefForm({
                    ...briefForm,
                    contentKind: event.target.value,
                  })
                }
              >
                {CONTENT_KINDS.map((kind) => (
                  <option key={kind}>{kind}</option>
                ))}
              </select>
            </div>
            <div>
              <Label>
                {tr ? translateUi(uiLanguage, "Diller (virgülle)") : translateUi(uiLanguage, "Locales (comma separated)")}
              </Label>
              <Input
                className="mt-1"
                value={briefForm.locales}
                onChange={(event) =>
                  setBriefForm({ ...briefForm, locales: event.target.value })
                }
              />
            </div>
            <div className="sm:col-span-2">
              <Label>{tr ? translateUi(uiLanguage, "Kanallar") : translateUi(uiLanguage, "Channels")}</Label>
              <div className="mt-2 flex flex-wrap gap-2">
                {CHANNELS.map((channel) => (
                  <button
                    type="button"
                    key={channel}
                    aria-pressed={briefForm.channels.includes(channel)}
                    title={formats[channel].join(" · ")}
                    onClick={() =>
                      setBriefForm((current) => ({
                        ...current,
                        channels: current.channels.includes(channel)
                          ? current.channels.filter(
                              (value) => value !== channel,
                            )
                          : [...current.channels, channel],
                      }))
                    }
                    className={`rounded-full border px-3 py-1.5 text-xs ${briefForm.channels.includes(channel) ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground"}`}
                  >
                    {names[channel]}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm:col-span-2">
              {draftIssues.length>0 && <div role="status" className="mb-3 space-y-1 rounded-lg border border-amber-300 p-3 text-sm">
                {draftIssues.map(({channel,issue})=><p key={channel}><strong>{names[channel as keyof typeof names]}</strong> · {
                  issue==="format" ? translateUi(uiLanguage,"Choose a compatible format","Uyumlu biçim seçin")+" ("+formats[channel as keyof typeof formats]?.join(", ")+")":
                  issue==="ad" ? translateUi(uiLanguage,"For ad review only","Yalnız reklam incelemesi için"):
                  issue==="video" ? translateUi(uiLanguage,"Add one video before review","İncelemeden önce bir video ekleyin"):
                  issue==="mix" ? translateUi(uiLanguage,"Check the number and types of files","Dosya sayısını ve türlerini kontrol edin"):
                  translateUi(uiLanguage,"Media needed for publication","Yayın için medya gerekli")
                }</p>)}
              </div>}
              <details className="mb-3 text-xs text-muted-foreground">
                <summary className="cursor-pointer">{translateUi(uiLanguage,"Other channels · planning only","Diğer kanallar · yalnızca planlama")}</summary>
                <p className="mt-2">{researchOnly.join(" · ")}</p>
                <p>{translateUi(uiLanguage,"Publishing support has not been verified.","Yayın desteği henüz doğrulanmadı.")}</p>
              </details>
              <Label>{tr ? translateUi(uiLanguage, "Medya dosyaları") : translateUi(uiLanguage, "Media files")}</Label>
              <div className="mt-2 rounded-xl border border-dashed p-4">
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-muted/60 px-4 py-3 text-sm font-medium hover:bg-muted">
                  {mediaUploading ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  {mediaUploading
                    ? tr
                      ? translateUi(uiLanguage, "Yükleniyor…")
                      : translateUi(uiLanguage, "Uploading…")
                    : tr
                      ? translateUi(uiLanguage, "Görsel veya MP4 seç")
                      : translateUi(uiLanguage, "Choose images or MP4")}
                  <input
                    className="sr-only"
                    type="file"
                    multiple
                    disabled={mediaUploading || briefMediaAssets.length >= 10}
                    accept="image/jpeg,image/png,image/webp,video/mp4"
                    onChange={(event) => {
                      void uploadBriefMedia(event.target.files);
                      event.target.value = "";
                    }}
                  />
                </label>
                <p className="mt-2 text-xs text-muted-foreground">
                  {tr
                    ? translateUi(uiLanguage, "En fazla 10 dosya. Görseller 15 MB, MP4 videolar 25 MB. Reel ve video için tek MP4 zorunludur.")
                    : translateUi(uiLanguage, "Up to 10 files. Images 15 MB, MP4 videos 25 MB. Reels and videos require exactly one MP4.")}
                </p>
                {briefMediaAssets.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {briefMediaAssets.map((asset) => (
                      <div
                        key={asset.id}
                        className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {asset.original_file_name}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {asset.media_kind} ·{" "}
                            {(asset.size_bytes / 1024 / 1024).toFixed(1)} MB
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={translateUi(uiLanguage, "Remove media", "Medyayı kaldır")}
                          onClick={() =>
                            setBriefMediaAssets((current) =>
                              current.filter((item) => item.id !== asset.id),
                            )
                          }
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <details className="sm:col-span-2">
                <summary className="cursor-pointer text-sm font-semibold">{translateUi(uiLanguage, "Channel versions", "Kanala özel metinler")}</summary>
                <p className="my-2 text-xs text-muted-foreground">{translateUi(uiLanguage,"Choose one version per account for each plan. Templates are editable and do not use AI.","Her plan için hesap başına bir sürüm seçin. Şablonlar düzenlenebilir ve yapay zekâ kullanmaz.")}</p>
                {briefForm.channels.map(ch=><div key={ch} className="mt-3 text-sm">
                  <label>{names[ch as keyof typeof names]}
                    <Textarea dir="auto" value={variants[ch]??""} maxLength={1500} placeholder={briefForm.caption}
                      onChange={e=>setVariants({...variants,[ch]:e.target.value})}/>
                  </label>
                  {!variants[ch] && <div className="flex flex-wrap gap-2 mt-1">
                    {[...new Set(briefForm.locales.split(",").map(l=>l.trim()).filter(Boolean))].map(lang=>
                      captionIdeas(lang,captionContext).map((text,index)=>
                        <button key={lang+index} type="button" title={text} disabled={text.length>1500}
                         className="rounded border px-2 py-1 text-xs hover:bg-muted"
                         onClick={()=>setVariants({...variants,[ch]:text})}>{lang} · {index===0?translateUi(uiLanguage,"Curriculum","Dersler"):translateUi(uiLanguage,"Application dates","Başvuru tarihleri")}</button>))}
                  </div>}
                  {briefForm.contentKind!=="AD_CREATIVE" && languages.map(lang=>{
                    const key=ch+":"+lang;
                    return <details key={key} className="mt-2 rounded border p-2">
                      <summary className="cursor-pointer">{names[ch as keyof typeof names]} · {lang} {variants[key]?.trim()?"✓":""}</summary>
                      <Textarea dir="auto" aria-label={key} maxLength={1500} value={variants[key]??""}
                        onChange={e=>setVariants({...variants,[key]:e.target.value})}/>
                      {!variants[key] && captionIdeas(lang,captionContext).map((text,i)=>
                        <button key={i} type="button" title={text} disabled={text.length>1500}
                          className="me-2 rounded border px-2 py-1 text-xs"
                          onClick={()=>setVariants({...variants,[key]:text})}>
                          {i===0?translateUi(uiLanguage,"Curriculum","Dersler"):translateUi(uiLanguage,"Application dates","Başvuru tarihleri")}
                        </button>)}
                    </details>
                  })}
                </div>)}
                {briefForm.channels.length>0 && <SocialPreview tr={tr} label={briefForm.title || briefForm.channels.join(" · ")}
                  item={{caption:briefForm.caption,channels:briefForm.channels,content_kind:briefForm.contentKind,
                    channel_copy:activeVariants,
                    preview_assets:briefMediaAssets.map(m=>({id:m.id,kind:m.media_kind,name:m.original_file_name}))}}/>}
              </details>
            <div>
              <Label>{translateUi(uiLanguage, "Campaign key")}</Label>
              <Input
                className="mt-1"
                value={briefForm.campaignKey}
                onChange={(event) =>
                  setBriefForm({
                    ...briefForm,
                    campaignKey: event.target.value,
                  })
                }
              />
            </div>
            <div>
              <Label>{translateUi(uiLanguage, "utm_campaign")}</Label>
              <Input
                className="mt-1"
                value={briefForm.utmCampaign}
                onChange={(event) =>
                  setBriefForm({
                    ...briefForm,
                    utmCampaign: event.target.value,
                  })
                }
              />
            </div>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200">
              {tr
                ? translateUi(uiLanguage, "utm_content sistem tarafından değişmez bir takip anahtarı olarak üretilecek. Böylece provider lead sayısı ile gerçek CRM sonucu ayrı ayrı doğrulanabilir.")
                : translateUi(uiLanguage, "utm_content is generated as an immutable system tracking key so provider leads and actual CRM outcomes can be verified separately.")}
            </div>
            <div className="sm:col-span-2">
              <Label>{translateUi(uiLanguage, "Caption / copy")}</Label>
              <Textarea
                className="mt-1 min-h-28"
                value={briefForm.caption}
                onChange={(event) =>
                  setBriefForm({ ...briefForm, caption: event.target.value })
                }
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBriefOpen(false)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createBrief.isPending ||
                mediaUploading ||
                !briefForm.title ||
                !briefForm.objective ||
                !briefForm.audience ||
                briefForm.channels.length === 0 ||
                !briefMediaValid
              }
              onClick={() => createBrief.mutate()}
            >
              {createBrief.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {tr ? translateUi(uiLanguage, "Taslak oluştur") : translateUi(uiLanguage, "Create draft")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {linkId ? translateUi(uiLanguage,"Link integration","Entegrasyon bağla") : tr ? translateUi(uiLanguage, "Sosyal hesap kaydı") : translateUi(uiLanguage, "Register social account")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label>{translateUi(uiLanguage, "Provider")}</Label>
              <Input
                className="mt-1"
                disabled={Boolean(linkId)} value={accountForm.provider}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    provider: event.target.value.toLowerCase(),
                  })
                }
              />
            </div>
            <div>
              <Label>{translateUi(uiLanguage, "Account key")}</Label>
              <Input
                className="mt-1"
                placeholder={translateUi(uiLanguage, "instagram:main")}
                disabled={Boolean(linkId)} value={accountForm.accountKey}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    accountKey: event.target.value.toLowerCase(),
                  })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Görünen ad") : translateUi(uiLanguage, "Display name")}</Label>
              <Input
                className="mt-1"
                disabled={Boolean(linkId)} value={accountForm.displayName}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    displayName: event.target.value,
                  })
                }
              />
            </div>
            <div>
              <Label>{tr ? translateUi(uiLanguage, "Hesap türü") : translateUi(uiLanguage, "Account type")}</Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                disabled={Boolean(linkId)} value={accountForm.accountKind}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    accountKind: event.target.value as typeof accountForm.accountKind,
                    currencyCode:
                      event.target.value === "AD_ACCOUNT"
                        ? accountForm.currencyCode
                        : "",
                  })
                }
              >
                <option value="PROFILE">{translateUi(uiLanguage, "Profile")}</option>
                <option value="PAGE">{translateUi(uiLanguage, "Page")}</option>
                <option value="CHANNEL">{translateUi(uiLanguage, "Channel")}</option>
                <option value="AD_ACCOUNT">{translateUi(uiLanguage, "Ad account")}</option>
              </select>
            </div>
            {accountForm.accountKind === "AD_ACCOUNT" && (
              <div>
                <Label>{tr ? translateUi(uiLanguage, "Hesap para birimi") : translateUi(uiLanguage, "Account currency")}</Label>
                <Input
                  className="mt-1 uppercase"
                  maxLength={3}
                  placeholder="USD"
                  disabled={Boolean(linkId)} value={accountForm.currencyCode}
                  onChange={(event) =>
                    setAccountForm({
                      ...accountForm,
                      currencyCode: event.target.value
                        .toUpperCase()
                        .replace(/[^A-Z]/g, ""),
                    })
                  }
                />
              </div>
            )}
            <div>
              <Label>
                {tr ? translateUi(uiLanguage, "Entegrasyon kasa anahtarı") : translateUi(uiLanguage, "Integration vault key")}
              </Label>
              <select
                className="mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={accountForm.integrationKey}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    integrationKey: event.target.value,
                  })
                }
              >
                <option value="">{translateUi(uiLanguage,"No connection","Bağlantı yok")}</option>
                {(accountIntegrations.data?.data ?? [])
                  .filter(
                    (item) =>
                      ["social", "social_media"].includes(
                        item.category.toLowerCase(),
                      ) ||
                      ["instagram", "facebook_messenger"].includes(item.key),
                  )
                  .map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.name} ({item.key})
                    </option>
                  ))}
              </select>
              {accountIntegrations.isError ? <Button type="button" variant="link" onClick={()=>void accountIntegrations.refetch()}>{translateUi(uiLanguage,"Retry loading integrations","Entegrasyonları tekrar yükle")}</Button>
                : accountIntegrations.isPending ? "…" : !accountIntegrations.data.data.length && <p>{translateUi(uiLanguage,"Enable a social connection in Integrations first.","Önce Entegrasyonlar bölümünde bir sosyal bağlantı açın.")}</p>}
            </div>
            <div>
              <Label>
                {tr ? translateUi(uiLanguage, "Harici hesap referansı") : translateUi(uiLanguage, "External account reference")}
              </Label>
              <Input
                className="mt-1"
                value={accountForm.externalAccountRef}
                onChange={(event) =>
                  setAccountForm({
                    ...accountForm,
                    externalAccountRef: event.target.value,
                  })
                }
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {tr
                  ? translateUi(uiLanguage, "Ham değer saklanmaz; yalnız SHA-256 özeti tutulur.")
                  : translateUi(uiLanguage, "The raw value is not stored; only its SHA-256 digest is retained.")}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAccountOpen(false)}>
              {tr ? translateUi(uiLanguage, "İptal") : translateUi(uiLanguage, "Cancel")}
            </Button>
            <Button
              disabled={
                createAccount.isPending || !canManage || (Boolean(linkId) && !accountForm.integrationKey) ||
                !accountForm.provider ||
                !accountForm.accountKey ||
                !accountForm.displayName ||
                (accountForm.accountKind === "AD_ACCOUNT" &&
                  accountForm.currencyCode.length !== 3)
              }
              onClick={() => createAccount.mutate()}
            >
              {createAccount.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {linkId ? translateUi(uiLanguage,"Link integration","Entegrasyon bağla") : tr ? translateUi(uiLanguage, "Kaydet") : translateUi(uiLanguage, "Register")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
