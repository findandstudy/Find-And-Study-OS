import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";

type Policy = { hash: string; providers: { provider: string; model: string }[] };
const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

/** Metadata is fetched before any document bytes are read or sent to the provider. */
export function useDocumentAiDisclosure(active: boolean, documents: object, publicSession?: string) {
  const { user } = useAuth(false);
  const { t } = useI18n();
  const context = JSON.stringify([user?.id ?? null, user?.role ?? null, publicSession ?? null]);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ policy: Policy; context: string } | null>(null);
  const [approval, setApproval] = useState<{ hash: string; context: string; documents: object } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setResult(null); setApproval(null); setFailed(false);
    if (!active) return;
    const controller = new AbortController();
    const timeout=window.setTimeout(()=>{setFailed(true);controller.abort();},10_000);
    const path = publicSession === undefined ? "/api/ai/document-provider-policy" : "/api/public/ai/document-provider-policy";
    void fetch(BASE_URL + path, { credentials: "include", cache: "no-store", signal: controller.signal,
      headers: publicSession === undefined ? {} : { "X-Application-Session": publicSession },
    }).then(async response => {
      if (!response.ok) throw new Error("unavailable");
      const policy: Policy = await response.json();
      if (!/^[a-f0-9]{64}$/.test(policy.hash) || !Array.isArray(policy.providers) || policy.providers.length < 1 || policy.providers.length > 3
        || policy.providers.some(p => !["anthropic", "openai", "gemini"].includes(p.provider) || typeof p.model !== "string" || p.model.length > 120)) throw new Error("unavailable");
      if (!controller.signal.aborted) setResult({ policy, context });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); }).finally(()=>window.clearTimeout(timeout));
    return () => {window.clearTimeout(timeout);controller.abort();};
  }, [active, context, publicSession, revision]);
  const policy = active && result?.context === context ? result.policy : null;
  const accepted = !!policy && approval?.hash === policy.hash && approval.context === context && approval.documents === documents;
  return {
    accepted,
    refreshMessage:t("studentIntake.refresh"),
    consent: accepted ? { providerPolicyHash: policy!.hash, providerConsent: true } : undefined,
    disclosure: active && <div className="w-full space-y-2 rounded-xl border p-3 text-sm" data-testid="document-ai-disclosure">
      {!failed && <p className="font-medium">{t("studentIntake.providers")}</p>}
      {policy && <ol className="space-y-1 text-xs text-muted-foreground">{policy.providers.map((provider, index) => <li className="break-words" key={index}>{index + 1}. {provider.provider} · {provider.model}</li>)}</ol>}
      {failed && <p role="alert" className="text-sm text-muted-foreground">{t("universityOnboarding.aiUnavailable")}</p>}
      <label className="flex items-start gap-2"><input type="checkbox" checked={accepted} disabled={!policy}
        onChange={event => setApproval(event.target.checked && policy ? { hash: policy.hash, context, documents } : null)} />
        <span>{t("studentIntake.readConsent")}</span></label>
      <Button type="button" variant="ghost" size="sm" onClick={() => { setResult(null); setApproval(null); setRevision(value => value + 1); }}>{t("common.retry")}</Button>
    </div>,
  };
}
