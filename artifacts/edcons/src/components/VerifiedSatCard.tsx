import { useAppDialogs } from "@/components/AppDialogsProvider";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useI18n } from "@/hooks/use-i18n";
import { apiFetch } from "@/lib/apiFetch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type SatProof = {
  score: { total: number; documentId: number; verifiedAt: string } | null;
  version: string | null;
  documents: { id: number; name: string; version: string }[];
};

export function VerifiedSatCard({ studentId, canVerify }: { studentId: number; canVerify: boolean }) {
  const { confirmAction } = useAppDialogs();
  const { t } = useI18n();
  const qc = useQueryClient();
  const base = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";
  const path = `${base}/api/students/${studentId}/sat-score`;
  const queryKey = ["student-verified-sat", studentId];
  const query = useQuery({
    queryKey, queryFn: async () => {
      const response = await apiFetch(path);
      if (!response.ok) throw new Error("SAT_UNAVAILABLE");
      return response.json() as Promise<SatProof>;
    },
  });
  const [documentId, setDocumentId] = useState("");
  const [score, setScore] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = query.data?.documents.find(doc => String(doc.id) === documentId);
  const total = Number(score);
  const validTotal = /^\d{3,4}$/.test(score) && total >= 400 && total <= 1600 && total % 10 === 0;

  async function record(revoke = false) {
    if (busy || !query.data || (!revoke && (!selected || !validTotal || !confirmed))) return;
    setBusy(true);
    setError("");
    try {
      const expectedVersion = query.data.version;
      const payload = revoke ? { expectedVersion } : { expectedVersion, documentId: selected!.id, documentVersion: selected!.version, total, confirmed };
      const response = await apiFetch(revoke ? `${path}/revoke` : path, {
        method: revoke ? "POST" : "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setError(t(response.status === 409 ? "studentSat.changed" : "common.error"));
        if (response.status === 409) await qc.invalidateQueries({ queryKey });
        return;
      }
      setConfirmed(false);
      setScore("");
      setDocumentId("");
      await qc.invalidateQueries({ queryKey });
    } catch { setError(t("common.error")); }
    finally { setBusy(false); }
  }

  return <Card className="space-y-3 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t("studentSat.title")}</h3>
      {query.data?.score && <Badge variant="secondary">{query.data.score.total} / 1600</Badge>}
    </div>
    {query.isPending && <p role="status">{t("common.loading")}</p>}
    {query.isError && <p role="alert">{t("common.error")}</p>}
    {query.data && !query.data.score && <p className="text-sm text-muted-foreground">{t("studentSat.none")}</p>}
    {canVerify && query.data && <div className="flex flex-col gap-3">
      {query.data.documents.length > 0 && <>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <label className="space-y-1 text-sm"><span>{t("studentSat.report")}</span>
            <select className="h-9 w-full rounded-md border bg-background px-2" value={documentId} onChange={event => { setDocumentId(event.target.value); setConfirmed(false); }}>
              <option value="">—</option>{query.data.documents.map(doc => <option key={doc.id} value={doc.id}>{doc.name}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm"><span>{t("studentSat.total")}</span>
            <Input type="number" min={400} max={1600} step={10} value={score} onChange={event => { setScore(event.target.value); setConfirmed(false); }} />
          </label>
        </div>
        {selected && <a className="w-fit text-sm text-primary underline" href={`${base}/api/documents/${selected.id}/download?disposition=inline`} target="_blank" rel="noreferrer">{t("studentSat.openReport")}</a>}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={!selected || !validTotal} onChange={event => setConfirmed(event.target.checked)} />{t("studentSat.confirm")}</label>
      </>}
      <div className="flex flex-wrap items-center gap-2">
        {query.data.documents.length > 0 && <Button size="sm" disabled={busy || !selected || !validTotal || !confirmed} onClick={() => void record()}>{t("studentSat.verify")}</Button>}
        {query.data.version && <Button size="sm" variant="outline" disabled={busy} onClick={async () => { if ((await confirmAction(t("studentSat.revokeConfirm")))) void record(true); }}>{t("studentSat.revoke")}</Button>}
      </div>
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </Card>;
}
