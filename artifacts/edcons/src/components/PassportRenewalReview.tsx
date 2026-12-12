import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetApplicationQueryKey } from "@workspace/api-client-react";
import { PASSPORT_RENEWAL_LABELS, type Language } from "@workspace/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiLanguage } from "@/lib/ui-localization";
import { apiFetch } from "@/lib/apiFetch";

type Suggestion = {
  passportNumber: string | null;
  issueDate: string | null;
  expiry: string | null;
  identityMismatch: boolean;
  expired: boolean;
  inconsistentDates: boolean;
};

type Renewal = {
  reason: "expired" | "needs_review";
  documentId: number | null;
  resolvedAt: string | null;
  aiState: "queued" | "reading" | "ready" | "manual" | null;
  suggestion: Suggestion | null;
};

type ReviewFields = { passportNumber: string; issueDate: string; expiry: string };

function pendingRead(data: Renewal) {
  return data.aiState === "queued" || data.aiState === "reading";
}

function PassportReviewForm({ data, copy, onVerify, saving, error }: {
  data: Renewal;
  copy: (typeof PASSPORT_RENEWAL_LABELS)[Language];
  onVerify: (values: ReviewFields) => Promise<void>;
  saving: boolean;
  error: string;
}) {
  const { t } = useUiLanguage();
  const [edits, setEdits] = useState<Partial<ReviewFields>>({});
  const values = {
    passportNumber: data.suggestion?.passportNumber ?? "",
    issueDate: data.suggestion?.issueDate ?? "",
    expiry: data.suggestion?.expiry ?? "",
    ...edits,
  };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onVerify(values);
  }
  const readStatus = pendingRead(data) ? copy.reading : data.aiState === "ready" ? copy.ready
    : data.aiState === "manual" ? copy.manual : null;

  return <>
    <a className="text-sm font-medium text-primary underline" href={"/api/documents/" + data.documentId + "/file"} target="_blank" rel="noreferrer">
      {copy.open}
    </a>
    {readStatus && <p role="status" className="rounded-lg border bg-muted/45 px-3 py-2 text-sm" data-testid="passport-renewal-ai-status">{readStatus}</p>}
    {data.suggestion?.identityMismatch && <p className="text-sm font-medium">{copy.identityMismatch}</p>}
    {data.suggestion?.expired && <p className="text-sm font-medium">{t("portalReadiness.reasons.passportExpired")}</p>}
    {data.suggestion?.inconsistentDates && <p className="text-sm font-medium">{copy.invalid}</p>}
    <form className="grid gap-3 sm:grid-cols-3 items-end" onSubmit={submit}>
      <label className="grid gap-1 text-sm">
        {t("apply.passportNumber")}
        <Input required name="passportNumber" dir="ltr" maxLength={30} value={values.passportNumber} disabled={saving}
          onChange={event => setEdits(current => ({ ...current, passportNumber: event.target.value }))} />
      </label>
      <label className="grid gap-1 text-sm">
        {t("apply.passportIssueDate")}
        <Input type="date" name="issueDate" dir="ltr" value={values.issueDate} disabled={saving}
          onChange={event => setEdits(current => ({ ...current, issueDate: event.target.value }))} />
      </label>
      <label className="grid gap-1 text-sm">
        {t("apply.passportExpiryDate")}
        <Input type="date" name="expiry" dir="ltr" required value={values.expiry} disabled={saving}
          onChange={event => setEdits(current => ({ ...current, expiry: event.target.value }))} />
      </label>
      <Button className="sm:col-span-3 justify-self-start" type="submit" disabled={saving}>{copy.verify}</Button>
      {error && <p role="alert" className="sm:col-span-3 text-sm text-destructive">{error}</p>}
    </form>
  </>;
}

export function PassportRenewalReview({ applicationId }: { applicationId: number }) {
  const { lang, t, dir } = useUiLanguage();
  const copy = PASSPORT_RENEWAL_LABELS[lang];
  const cache = useQueryClient();
  const path = "/api/applications/" + applicationId + "/passport-renewal";
  const queryKey = [path];
  const { data, isError } = useQuery<Renewal | null>({
    queryKey,
    queryFn: async () => {
      const response = await apiFetch(path);
      if (!response.ok) throw new Error("Passport renewal could not be read");
      return response.json();
    },
    refetchInterval: query => {
      const renewal = query.state.data;
      return renewal && !renewal.resolvedAt && (!renewal.documentId || pendingRead(renewal)) ? 5000 : false;
    },
  });
  const [error, setError] = useState<"invalid" | "changed" | "connection" | null>(null);
  const [saving, setSaving] = useState(false);

  async function verify(fields: ReviewFields) {
    if (!data?.documentId || saving) return;
    setError(null);
    setSaving(true);
    try {
      const response = await apiFetch(path + "/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: data.documentId, ...fields, issueDate: fields.issueDate || null }),
      });
      if (!response.ok) {
        setError(response.status === 422 ? "invalid" : "changed");
        return;
      }
      await Promise.all([cache.invalidateQueries({ queryKey }), cache.invalidateQueries({ queryKey: getGetApplicationQueryKey(applicationId) })]);
    } catch {
      setError("connection");
    } finally {
      setSaving(false);
    }
  }

  if (isError) return <p role="status" className="text-sm text-muted-foreground">{t("common.error")}</p>;
  if (!data) return null;
  return <section dir={dir} className="rounded-2xl border bg-card p-4 space-y-3">
    <h2 className="font-semibold">{copy.heading}</h2>
    {data.resolvedAt
      ? <p role="status" className="text-sm text-muted-foreground">{copy.verified}</p>
      : <>
        <p className="text-sm text-muted-foreground">{data.reason === "expired"
          ? t("portalReadiness.reasons.passportExpired") : copy.reviewExpiry}</p>
        {data.documentId
          ? <PassportReviewForm key={data.documentId} data={data} copy={copy} onVerify={verify} saving={saving}
            error={error === "connection" ? t("common.error") : error ? copy[error] : ""} />
          : <p className="text-sm">{copy.waiting}</p>}
      </>}
  </section>;
}
