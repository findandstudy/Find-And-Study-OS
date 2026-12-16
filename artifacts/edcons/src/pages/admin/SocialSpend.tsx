import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pager } from "./SocialCalendar";
import { spendAmount } from "./SocialOutcomes";

type Statement = {
  id: string;
  day: string;
  amount_minor: string;
  currency_code: string;
  evidence_sha256: string;
  decision: "APPROVE" | "REJECT" | null;
  created_by: number;
};
type Props = {
  scope: string;
  id: string;
  tr: boolean;
  currency: string;
  userId: number;
  canManage: boolean;
  canApprove: boolean;
  reported: string | null;
};
async function digest(file: File) {
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("FILE_SIZE");
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export function SocialSpend({
  scope,
  id,
  tr,
  currency,
  userId,
  canManage,
  canApprove,
  reported,
}: Props) {
  const { lang: uiLanguage } = useUiLanguage();
  const client = useQueryClient(),
    [open, setOpen] = useState(false),
    [page, set] = useState(0);
  const [file, select] = useState<File | null>(null);
  const path = "/api/social/ad-campaigns/" + id + "/statements";
  const data = useQuery<{ data: Statement[]; more: boolean }>({
    queryKey: ["social-operations", "spend", scope, id, page],
    queryFn: () => customFetch(path + "?limit=12&offset=" + page * 12),
    enabled: open,
    retry: false,
  });
  const action = useMutation({
    mutationFn: async (
      input: { entry: FormData } | { row: Statement; decision: string },
    ) => {
      const requestKey = crypto.randomUUID();
      if ("entry" in input) {
        if (!file) throw new Error("FILE_REQUIRED");
        return customFetch(path, {
          method: "POST",
          body: JSON.stringify({
            requestKey,
            currency,
            day: input.entry.get("day"),
            amountMinor: Number(input.entry.get("amount")),
            campaignReference: input.entry.get("ref"),
            evidence: await digest(file),
          }),
        });
      }
      const { row, decision } = input;
      const evidence =
        decision === "APPROVE" && file
          ? await digest(file)
          : row.evidence_sha256;
      if (decision === "APPROVE" && (!file || evidence !== row.evidence_sha256))
        throw new Error("EVIDENCE_MISMATCH");
      return customFetch("/api/social/ad-statements/" + row.id + "/review", {
        method: "POST",
        body: JSON.stringify({ requestKey, decision, evidence }),
      });
    },
    onSuccess: async () => {
      set(0);
      await client.invalidateQueries({ queryKey: ["social-operations"] });
    },
  });
  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="space-y-3 rounded-xl border p-3 text-xs"
    >
      <summary className="cursor-pointer font-medium">
        {translateUi(uiLanguage, "Reviewed spend", "Onaylı harcama")} ·{" "}
        {reported == null ? "—" : spendAmount(currency, reported)}
      </summary>
      <p>
        {translateUi(
          uiLanguage,
          "Closed UTC days only. Check the reported amount against the provider file. The file stays in your browser. The system compares the file digest and campaign ID.",
          "Yalnızca kapanmış UTC günleri. Sağlayıcı raporunu seçin ve tutarı kontrol edin. Dosya tarayıcıda kalır. Sistem raporun parmak izini ve kampanya kimliğini karşılaştırır.",
        )}
      </p>
      {(canManage || canApprove) && (
        <label className="block">
          {translateUi(uiLanguage, "Report file", "Rapor dosyası")} · 10 MB
          <Input
            type="file"
            onChange={(e) => select(e.target.files?.[0] ?? null)}
          />
        </label>
      )}
      {canManage && (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate({ entry: new FormData(e.currentTarget) });
          }}
        >
          <label>
            {translateUi(
              uiLanguage,
              "Provider campaign ID",
              "Sağlayıcı kampanya kimliği",
            )}
            <Input name="ref" required maxLength={512} />
          </label>
          <label>
            {translateUi(uiLanguage, "Spend day", "Harcama günü")} · UTC
            <Input type="date" name="day" required />
          </label>
          <label>
            {currency} ·{" "}
            {translateUi(uiLanguage, "Minor units", "En küçük para birimi")}
            <Input name="amount" required type="number" min={0} step={1} />
          </label>
          <Button size="sm" disabled={action.isPending || !file}>
            {translateUi(uiLanguage, "Submit for review", "İncelemeye gönder")}
          </Button>
        </form>
      )}
      {action.isError && (
        <p role="alert" className="text-destructive">
          {translateUi(
            uiLanguage,
            "Could not record this statement. Check the file, campaign and date.",
            "Kayıt işlenemedi. Dosyayı, kampanyayı ve tarihi kontrol edin.",
          )}
        </p>
      )}
      {action.isSuccess && (
        <p role="status">{translateUi(uiLanguage, "Saved", "Kaydedildi")}</p>
      )}
      {data.isError ? (
        <Button onClick={() => void data.refetch()}>
          {translateUi(uiLanguage, "Retry", "Tekrar dene")}
        </Button>
      ) : data.isPending ? (
        "…"
      ) : (
        data.data.data.map((row) => (
          <article key={row.id} className="space-y-2 border-t pt-2">
            <p>
              {row.day} ·{" "}
              {spendAmount(row.currency_code, row.amount_minor, uiLanguage)} ·{" "}
              {translateUi(
                uiLanguage,
                row.decision === "APPROVE"
                  ? "Approved"
                  : row.decision === "REJECT"
                    ? "Rejected"
                    : "Pending",
              )}
            </p>
            <code className="break-all">SHA-256 · {row.evidence_sha256}</code>
            {canApprove && !row.decision && row.created_by !== userId && (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={!file || action.isPending}
                  onClick={() => action.mutate({ row, decision: "APPROVE" })}
                >
                  {translateUi(
                    uiLanguage,
                    "Match report and approve",
                    "Raporla eşleştir ve onayla",
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={action.isPending}
                  onClick={() => action.mutate({ row, decision: "REJECT" })}
                >
                  {translateUi(uiLanguage, "Reject", "Reddet")}
                </Button>
              </div>
            )}
          </article>
        ))
      )}
      <Pager page={page} more={data.data?.more} tr={tr} set={set} />
    </details>
  );
}
