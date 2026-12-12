
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetApplicationQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUiLanguage } from "@/lib/ui-localization";
import { apiFetch } from "@/lib/apiFetch";

type Renewal = { reason: "expired" | "needs_review"; documentId: number | null; resolvedAt: string | null };

export function PassportRenewalReview({ applicationId }: { applicationId: number }) {
  const { lang } = useUiLanguage();
  const tr = lang === "tr";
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
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [verified, setVerified] = useState(false);

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data?.documentId || saving) return;
    const fields = new FormData(event.currentTarget);
    setError("");
    setSaving(true);
    try {
      const response = await apiFetch(path + "/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          documentId: data.documentId,
          passportNumber: fields.get("passportNumber"),
          issueDate: fields.get("issueDate") || null,
          expiry: fields.get("expiry"),
        }),
      });
      if (!response.ok) {
        setError(response.status === 422
          ? tr ? "Pasaport numarasını ve geçerli tarihleri kontrol edin." : "Check the passport number and the dates."
          : tr ? "Kayıt değişmiş olabilir. Başvuruyu yenileyip tekrar deneyin." : "The request may have changed. Refresh the application and try again.");
        return;
      }
      setVerified(true);
      await Promise.all([cache.invalidateQueries({ queryKey }), cache.invalidateQueries({ queryKey: getGetApplicationQueryKey(applicationId) })]);
    } catch {
      setError(tr ? "Bağlantı kurulamadı. Tekrar deneyin." : "The connection was interrupted. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (isError) return <p role="status" className="text-sm text-muted-foreground">{tr ? "Pasaport durumu yüklenemedi." : "Passport status could not be loaded."}</p>;
  if (!data) return null;
  return <section className="rounded-2xl border bg-card p-4 space-y-3">
    <h2 className="font-semibold">{tr ? "Pasaport yenileme" : "Passport renewal"}</h2>
    {data.resolvedAt || verified
      ? <p role="status" className="text-sm text-muted-foreground">{tr ? "Güncel pasaport doğrulandı." : "The replacement passport was verified."}</p>
      : <>
        <p className="text-sm text-muted-foreground">{data.reason === "expired"
          ? tr ? "Pasaport süresi dolmuş." : "The passport has expired."
          : tr ? "Pasaport tarihi kontrol edilmeli." : "The passport expiry needs review."}</p>
        {data.documentId ? <>
          <a className="text-sm font-medium text-primary underline" href={"/api/documents/" + data.documentId + "/file"} target="_blank" rel="noreferrer">
            {tr ? "Yüklenen pasaportu aç" : "Open uploaded passport"}
          </a>
          <form className="grid gap-3 sm:grid-cols-3 items-end" onSubmit={verify}>
            <label className="grid gap-1 text-sm">{tr ? "Pasaport numarası" : "Passport number"}<Input required name="passportNumber" maxLength={30} /></label>
            <label className="grid gap-1 text-sm">{tr ? "Düzenleme tarihi" : "Issue date"}<Input type="date" name="issueDate" /></label>
            <label className="grid gap-1 text-sm">{tr ? "Son geçerlilik tarihi" : "Expiry date"}<Input type="date" required name="expiry" /></label>
            <Button className="sm:col-span-3 justify-self-start" type="submit" disabled={saving}>{tr ? "Pasaportu doğrula" : "Verify passport"}</Button>
            {error && <p role="alert" className="sm:col-span-3 text-sm text-destructive">{error}</p>}
          </form>
        </> : <p className="text-sm">{tr ? "Yeni belge bekleniyor." : "Waiting for a replacement passport."}</p>}
      </>}
  </section>;
}
