import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Upload, CheckCircle2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  uploadDocumentFile,
  createDocumentRecord,
} from "@/lib/uploadDocumentFile";
import {
  APPLICATION_DOCUMENT_ACCEPT_ATTRIBUTE,
  APPLICATION_DOCUMENT_HELP_TEXT,
} from "@/lib/fileUploadValidation";
export interface StudentMissingRequest {
  id: number;
  applicationId: number;
  fileName: string;
  isCustom: boolean;
  note?: string | null;
  respondedAt?: string | null;
  fulfilledAt?: string | null;
}
export function applicationRequests(
  rows: StudentMissingRequest[],
  applicationId: number,
) {
  return rows.filter(
    (r) => r.applicationId === applicationId && !r.fulfilledAt,
  );
}
export function StudentApplicationRequests({
  applicationId,
  rows,
  loading,
  error,
  retry,
}: {
  applicationId: number;
  rows: StudentMissingRequest[];
  loading: boolean;
  error: boolean;
  retry: () => void;
}) {
  const { t } = useI18n(),
    { toast } = useToast(),
    qc = useQueryClient(),
    [busy, setBusy] = useState<number | null>(null);
  async function upload(row: StudentMissingRequest, file: File) {
    if (
      busy !== null ||
      row.applicationId !== applicationId ||
      row.respondedAt ||
      row.fulfilledAt
    )
      return;
    setBusy(row.id);
    try {
      const stored = await uploadDocumentFile(file);
      await createDocumentRecord({
        name: row.fileName,
        type: row.isCustom ? "other" : row.fileName,
        applicationId,
        respondingToNoteId: row.id,
        originalFileName: file.name,
        ...stored,
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["student-missing-docs"] }),
        qc.invalidateQueries({ queryKey: ["student-documents"] }),
        qc.invalidateQueries({ queryKey: ["student-apps-list"] }),
        qc.invalidateQueries({
          queryKey: ["app-missing-notes-" + applicationId],
        }),
        qc.invalidateQueries({ queryKey: ["documents", applicationId] }),
      ]);
      toast({ title: t("account.toastDocUploaded") });
    } catch (e) {
      toast({
        title: t("account.toastUploadFailed"),
        description: e instanceof Error ? e.message : undefined,
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  }
  if (loading)
    return (
      <p role="status" className="px-5 pb-3 text-xs text-muted-foreground">
        {t("common.loading")}
      </p>
    );
  if (error)
    return (
      <div
        role="alert"
        className="mx-5 mb-4 flex items-center gap-2 text-sm text-destructive"
      >
        {t("common.error")}
        <Button size="sm" variant="outline" onClick={retry}>
          {t("common.retry")}
        </Button>
      </div>
    );
  if (!rows.length) return null;
  return (
    <section
      className="mx-4 mb-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50/50 p-3 dark:border-amber-900 dark:bg-amber-950/20 sm:mx-5"
      aria-label={t("account.pendingRequests")}
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        {t("account.pendingRequests")} · {rows.length}
      </h3>
      <p className="text-xs text-muted-foreground">
        {t("account.pendingRequestsDesc")}
      </p>
      {rows.map((row) => {
        const key = "docTypes." + row.fileName,
          translated = t(key),
          label = row.isCustom
            ? row.fileName
            : translated === key
              ? row.fileName.replace(/_/g, " ")
              : translated;
        return (
          <div key={row.id} className="space-y-2 rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="text-sm">{label}</strong>
              {row.respondedAt && (
                <Badge variant="outline" className="gap-1 text-xs">
                  <CheckCircle2 className="h-3 w-3" />
                  {t("account.badgeUploadedAwaiting")}
                </Badge>
              )}
            </div>
            {row.note && (
              <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                {row.note}
              </p>
            )}
            {!row.respondedAt && (
              <label className="block space-y-1 text-xs font-medium">
                <span className="flex items-center gap-1.5">
                  <Upload className="h-3.5 w-3.5" />
                  {busy === row.id
                    ? t("appDocsPanel.uploading")
                    : t("account.uploadActionUpload")}{" "}
                  · {label}
                </span>
                <input
                  type="file"
                  aria-label={t("account.uploadActionUpload") + " · " + label}
                  accept={APPLICATION_DOCUMENT_ACCEPT_ATTRIBUTE}
                  disabled={busy !== null}
                  className="block w-full min-w-0 rounded-lg border bg-background p-2 text-xs file:me-2 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1 file:text-primary disabled:opacity-50"
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (file) void upload(row, file);
                  }}
                />
                <span className="block font-normal text-muted-foreground">
                  {APPLICATION_DOCUMENT_HELP_TEXT}
                </span>
              </label>
            )}
          </div>
        );
      })}
    </section>
  );
}
