import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/apiFetch";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { mergeRelationLabel, mergeReviewUrl } from "./StudentMergePreflight";

type Review = {
  id: string; sourceId: number; targetId: number; requestedBy: number; approvedBy: number | null;
  state: "pending" | "applied" | "reverted"; planHash: string; expiresAt: string;
  moves: { relation: string; count: number }[];
};

export function StudentMergeReviews({ revision, onUpdated }: { revision: number; onUpdated: () => void }) {
  const { user } = useAuth();
  const { lang } = useUiLanguage();
  const tr = (en: string, turkish: string) => translateUi(lang, en, turkish);
  const [enabled, setEnabled] = useState(false);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [current, setCurrent] = useState<Review | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (user?.role !== "super_admin") return;
    const controller = new AbortController();
    void apiFetch(mergeReviewUrl, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("MERGE_REQUESTS_FAILED");
        const data = await response.json() as { enabled: boolean; reviews: Review[] };
        if (!controller.signal.aborted) { setEnabled(data.enabled); setReviews(data.reviews); }
      })
      .catch(() => { if (!controller.signal.aborted) { setEnabled(false); setReviews([]); } });
    return () => controller.abort();
  }, [user?.id, user?.role, revision, refresh]);
  if (user?.role !== "super_admin" || !enabled) return null;
  const names = {
    pending: tr("Awaiting approval", "Onay bekliyor"),
    applied: tr("Merged", "Birleştirildi"),
    reverted: tr("Restored", "Geri alındı"),
  };
  async function decide() {
    if (!current || !confirmed || busy || (current.state === "pending" && current.requestedBy === user!.id)) return;
    setBusy(true);
    setError("");
    try {
      const action = current.state === "pending" ? "approve" : "revert";
      const response = await apiFetch(`${mergeReviewUrl}/${current.id}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planHash: current.planHash, expectedActorId: user!.id, confirm: true }) });
      if (!response.ok) {
        const code = (await response.json().catch(() => ({})))?.code;
        setError(code === "MERGE_RESTORE_CHANGED"
          ? tr("The records changed after the merge. Review them before restoring.", "Kayıtlar birleştirmeden sonra değişti. Geri almadan önce inceleyin.")
          : tr("The approval could not be applied. Refresh and review the current records.", "Onay uygulanamadı. Sayfayı yenileyip güncel kayıtları inceleyin."));
        return;
      }
      setCurrent(null);
      setRefresh(value => value + 1);
      onUpdated();
    } catch { setError(tr("The request could not be completed.", "İşlem tamamlanamadı.")); }
    finally { setBusy(false); }
  }

  return <Card>
    <CardHeader className="flex flex-row items-center justify-between gap-4">
      <CardTitle className="text-base">{tr("Student merge approvals", "Öğrenci birleştirme onayları")}</CardTitle>
      <Button variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{tr("Refresh approvals", "Onayları yenile")}</Button>
    </CardHeader>
    <CardContent className="space-y-2">
      {reviews.length === 0 && <p className="text-sm text-muted-foreground">{tr("No merge requests.", "Birleştirme talebi bulunmuyor.")}</p>}
      {reviews.map(review => <div key={review.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
        <div><p className="font-medium">#{review.sourceId} → #{review.targetId}</p><p className="text-xs text-muted-foreground">{names[review.state]}</p></div>
        {review.state !== "reverted" && <Button size="sm" variant="outline" onClick={() => { setConfirmed(false); setError(""); setCurrent(review); }}>
          {review.state === "pending" ? tr("Review request", "Talebi incele") : tr("Review restore", "Geri almayı incele")}
        </Button>}
      </div>)}
    </CardContent>
    <Dialog open={current !== null} onOpenChange={value => { if (!value && !busy) setCurrent(null); }}>
      {current && <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{current.state === "pending" ? tr("Review student merge", "Öğrenci birleştirmesini incele") : tr("Restore student records", "Öğrenci kayıtlarını geri al")}</DialogTitle>
          <DialogDescription>{tr("Source profile", "Kaynak profil")} #{current.sourceId} · {tr("Target profile", "Hedef profil")} #{current.targetId}</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 ps-5 text-sm">{current.moves.map(move =>
          <li key={move.relation}>{mergeRelationLabel(lang, move.relation)} · {move.count}</li>)}</ul>
        {current.state === "pending" && current.requestedBy === user.id
          ? <p className="text-sm text-muted-foreground">{tr("A different administrator must approve this request.", "Bu talebi başka bir yönetici onaylamalı.")}</p>
          : <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
            {current.state === "pending" ? tr("I checked the target profile and linked records.", "Hedef profili ve bağlı kayıtları kontrol ettim.")
              : tr("I checked the records that will be restored.", "Geri alınacak kayıtları kontrol ettim.")}
          </label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setCurrent(null)}>{tr("Back", "Geri")}</Button>
          <Button disabled={busy || !confirmed} onClick={() => void decide()}>{current.state === "pending" ? tr("Approve merge", "Birleştirmeyi onayla") : tr("Restore records", "Kayıtları geri al")}</Button>
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  </Card>;
}
