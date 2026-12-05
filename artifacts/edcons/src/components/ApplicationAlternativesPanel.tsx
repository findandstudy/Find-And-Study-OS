import { useState, useEffect, useRef } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/apiFetch";
import { formatCourseFinderCurrency } from "@/lib/courseFinderCurrency";
import { resolveProposalBranding, type ProposalBrandingSettings, type ProposalAgencyProfile } from "@/lib/proposalBranding";

type Option = { program: { id: number; name: string; universityName: string; city: string | null; country: string; language: string | null; degree: string | null; fee: number | null; currency: string | null; feeType: string | null }; location: string; priceComparison: string };
type Offer = { id: number; contentHash: string; expiresAt: string; alternatives: Option[]; assessment: { academicStatus: string; reasons: {code: string; outcome: string; detail?: string}[] }; learnerProfile: {gradeValue?: number; gradeScale?: string; languageTest?: string; languageOverall?: number; completedEducationLevel?: string}; previewAt?: string; publishable?: boolean; searchLimited?: boolean };
type Data = { preparation?: { status: string; attempts: number; draft: Offer | null } | null; offers: Offer[]; canPrepare: boolean; decisions: { id: number; offerId: number; decision: string; programId: number | null }[] };
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await apiFetch(path, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error("ALTERNATIVE_REQUEST_FAILED");
  return response.json();
}
export function ApplicationAlternativesPanel({ applicationId, stage, student = false }: { applicationId: number; stage: string; student?: boolean }) {
  const { t, lang } = useI18n(), { user } = useAuth(), cache = useQueryClient();
  const scope = `${user?.id}:${user?.role}:${applicationId}`, currentScope = useRef(scope);
  currentScope.current = scope;
  const [open, setOpen] = useState(stage === "eligibility_review"), [prepared, setPrepared] = useState<{ scope: string; offer: Offer } | null>(null);
  const preview = prepared?.scope === scope ? prepared.offer : null;
  const [confirm, setConfirm] = useState(false), [pdfBusy, setPdfBusy] = useState(false), [pdfError, setPdfError] = useState(false);
  const path = `/api/applications/${applicationId}/alternatives`, key = ["application-alternatives", user?.id, user?.role, applicationId];
  const decisionKeys = useRef(new Map<string, string>());
  useEffect(() => { setPrepared(null); setConfirm(false); setPdfError(false); decisionKeys.current.clear(); }, [scope]);
  const query = useQuery({ queryKey: key, queryFn: () => request<Data>(path), enabled: open && Boolean(user), retry: false, staleTime: 0, refetchInterval: query => query.state.data?.preparation?.status === "queued" ? 15000 : false });
  const action = useMutation({ mutationFn: async (value: { type: "preview" | "publish" | "decision"; body: unknown }) => {
    const response = await request<Offer | { programId?: number }>(`${path}/${value.type}`, value.body);
    if (currentScope.current !== scope) return response;
    if (value.type === "preview") { setPrepared({scope, offer: response as Offer}); setConfirm(false); }
    else { setPrepared(null); setConfirm(false); await cache.invalidateQueries({ queryKey: key }); }
    return response;
  } });
  const latest = query.data?.offers[0], automaticDraft = !student && query.data?.canPrepare ? query.data.preparation?.draft : null, visible = preview ?? latest ?? automaticDraft;
  const choice = query.data?.decisions.find(row => row.offerId === latest?.id);
  const interested = choice?.decision === "interested" ? choice.programId : null;
  async function pdf(offer: Offer) {
    setPdfBusy(true); setPdfError(false);
    try {
      const { generateProposalPdf } = await import("@/lib/generateProposalPdf");
      const agencySide = ["agent", "sub_agent", "agent_staff"].includes(user?.role ?? "");
      const settings = await request<ProposalBrandingSettings>("/api/settings/branding");
      const agency = agencySide ? await request<ProposalAgencyProfile>("/api/agents/me") : undefined;
      if (currentScope.current !== scope) return;
      const branding = resolveProposalBranding(user?.role, settings, agency);
      await generateProposalPdf({ ...branding, logoDataUrl: agencySide ? branding.logoSrc : "/api/settings/branding/logo?variant=pdf",
        hideServiceFee: true, showCommission: false,
        alternativeOffer: { receiptId: offer.id, contentHash: offer.contentHash, expiresAt: offer.expiresAt },
        programs: offer.alternatives.map(({ program }) => ({ id: program.id, name: program.name, degree: program.degree, language: program.language,
          tuitionFee: program.fee, currency: program.currency, feeType: program.feeType || "Unconfirmed fee period",
          universityName: program.universityName, universityCity: program.city, universityCountry: program.country })) });
    } catch { setPdfError(true); } finally { setPdfBusy(false); }
  }
  function decide(decision: string, programId: number | null) {
    if (!latest) return;
    const intent = `${latest.id}:${decision}:${programId}`;
    const requestKey = decisionKeys.current.get(intent) ?? crypto.randomUUID();
    decisionKeys.current.set(intent, requestKey);
    action.mutate({ type: "decision", body: { offerId: latest.id, requestKey, decision, programId, consent: true } });
  }
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="rounded-xl border bg-card text-card-foreground">
    <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{t("applicationAlternatives.title")}</summary>
    {open && <div className="space-y-3 border-t p-4">
      <p className="text-xs text-muted-foreground">{t("applicationAlternatives.notice")}</p>
      {query.isLoading && <p role="status">{t("common.loading")}</p>}
      {query.isError && <div role="alert"><p>{t("applicationAlternatives.error")}</p><Button variant="outline" onClick={() => void query.refetch()}>{t("common.retry")}</Button></div>}
      {!student && query.data?.preparation && <p role="status" className="break-words rounded-lg bg-muted p-3 text-xs">{t("applicationAlternatives.preparationNotice")} · {t(`applicationAlternatives.preparation_${query.data.preparation.status}`)}</p>}
      {!student && query.data?.canPrepare && <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate({ type: "preview", body: {} })}>{t("applicationAlternatives.preview")}</Button>}
      {query.data && !visible && <p className="text-sm text-muted-foreground">{t("applicationAlternatives.empty")}</p>}
      {visible && <>
        <ul className="space-y-1 text-sm" aria-label={t("catalogPage.requirements")}>
          {visible.assessment.reasons.filter(reason => reason.outcome !== "pass").slice(0, 20).map((reason, index) => {
            const grade = reason.code.startsWith("grade_"), language = reason.code.startsWith("language_"), education = reason.code.startsWith("education_");
            const label = t(grade ? "account.gpa" : language ? "account.languageScore" : education ? "account.education" : "catalogPage.requirements");
            const actual = grade && visible.learnerProfile.gradeValue != null ? `${visible.learnerProfile.gradeValue} / ${visible.learnerProfile.gradeScale}`
              : language && visible.learnerProfile.languageOverall != null ? `${visible.learnerProfile.languageTest} ${visible.learnerProfile.languageOverall}` : "";
            return <li key={`${reason.code}:${index}`} className={`break-words ${reason.outcome === "fail" ? "text-destructive" : "text-muted-foreground"}`}>
              {reason.outcome === "fail" ? "× " : "… "}{label}{actual && `: ${actual}`}{reason.outcome === "fail" && reason.detail ? ` → ${["grade_not_met", "language_not_met"].includes(reason.code) ? "≥ " : ""}${reason.detail}${reason.code === "grade_not_met" && visible.learnerProfile.gradeScale ? ` / ${visible.learnerProfile.gradeScale}` : ""}` : ` · ${t("studentJourney.needsReview")}`}
            </li>;
          })}
        </ul>
        <p className="break-words text-xs text-muted-foreground"><time dateTime={visible.expiresAt}>{t("stageDocs.validUntilLabel", {date:new Date(visible.expiresAt).toLocaleString(lang)})}</time>{Date.parse(visible.expiresAt)<=Date.now() && ` · ${t("stageDocs.validUntilExpired")}`}</p>
        {visible.alternatives.length === 0 && <p>{t("applicationAlternatives.empty")}</p>}
        <div className="space-y-2">{visible.alternatives.map(({ program, priceComparison }) => <div key={program.id} className="min-w-0 space-y-1 rounded-xl border p-3 text-sm">
          <p className="break-words font-semibold">{program.name}</p>
          <p className="break-words">{program.universityName} · {program.city} · {program.country}</p>
          <p>{program.degree} · {program.language}</p>
          <p>{formatCourseFinderCurrency(program.fee, program.currency)} · {program.feeType}</p>
          <p className="text-xs text-muted-foreground">{t(priceComparison === "comparable" ? "applicationAlternatives.comparable" : "applicationAlternatives.separate")}</p>
          {student && latest && Date.parse(latest.expiresAt) > Date.now() && <Button variant="outline" disabled={action.isPending} onClick={() => decide("interested", program.id)}>{t("applicationAlternatives.interest")}</Button>}
        </div>)}</div>
        {preview && <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} disabled={!preview.publishable || action.isPending}/>{t("applicationAlternatives.confirm")}</label>
          <Button disabled={!preview.publishable || !confirm || action.isPending} onClick={() => action.mutate({ type: "publish", body: { contentHash: preview.contentHash, previewAt: preview.previewAt, confirm: true } })}>{t("applicationAlternatives.publish")}</Button>
        </div>}
        {!preview && latest && <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={pdfBusy} onClick={() => void pdf(latest)}>PDF</Button>
          {student && <><Button variant="outline" disabled={action.isPending} onClick={() => decide("request_adviser", null)}>{t("applicationAlternatives.adviser")}</Button><Button variant="outline" disabled={action.isPending} onClick={() => decide("not_interested", null)}>{t("applicationAlternatives.decline")}</Button></>}
        </div>}
        {choice && <p role="status" className="text-sm">{student ? t("applicationAlternatives.recorded") : `${t("common.student")}: ${t(choice.decision === "interested" ? "applicationAlternatives.interest" : choice.decision === "request_adviser" ? "applicationAlternatives.adviser" : "applicationAlternatives.decline")}`}</p>}
        {student && interested && <Link className="inline-block text-sm font-medium text-primary underline" href={`/student/course-finder?programId=${interested}`}>{t("applicationAlternatives.continue")}</Link>}
      </>}
      {(action.isError || pdfError) && <p role="alert" className="text-sm text-destructive">{t("applicationAlternatives.error")}</p>}
    </div>}
  </details>;
}
