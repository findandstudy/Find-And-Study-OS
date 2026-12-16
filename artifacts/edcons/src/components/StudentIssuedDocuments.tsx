import { useState, useEffect } from "react";
import { Download, Eye, FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { useDocumentPreview } from "@/components/DocumentPreviewDialog";
import {
  downloadApplicationStageDocument,
  loadApplicationStageDocument,
} from "@/lib/downloadApplicationStageDocument";
import { formatDate } from "@/lib/i18n";
import { useDateFormatPublic } from "@/hooks/use-date-format";

type IssuedDocument = {
  id: number;
  stage: string;
  fileName: string;
  mimeType?: string;
  createdAt?: string;
  sizeBytes?: number;
  uploadedByName?: string;
};
export function StudentIssuedDocuments({
  applicationId,
  documents,
  label,
}: {
  applicationId: number;
  documents: IssuedDocument[];
  label: (stage: string) => string;
}) {
  const { t, lang } = useI18n(),
    { toast } = useToast(),
    dateFormat = useDateFormatPublic();
  const [busy, setBusy] = useState<number | null>(null);
  const { openPreview, dialog, previewState } = useDocumentPreview();
  useEffect(() => {
    const href = previewState?.href;
    return () => {
      if (href?.startsWith("blob:")) URL.revokeObjectURL(href);
    };
  }, [previewState?.href]);
  const act = async (doc: IssuedDocument, view: boolean) => {
    setBusy(doc.id);
    try {
      if (view) {
        const blob = await loadApplicationStageDocument(applicationId, doc.id);
        if (
          ![
            "application/pdf",
            "image/jpeg",
            "image/png",
            "image/webp",
          ].includes(blob.type)
        )
          throw Error("Unsupported preview");
        const isPdf = blob.type === "application/pdf";
        const href = isPdf
          ? URL.createObjectURL(blob)
          : await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(Error("Image unavailable"));
              reader.readAsDataURL(blob);
            });
        openPreview({
          name: doc.fileName,
          kind: blob.type === "application/pdf" ? "pdf" : "image",
          href,
          revokeOnClose: isPdf,
          canvasPdf: blob.type === "application/pdf",
          pdfData:
            blob.type === "application/pdf"
              ? await blob.arrayBuffer()
              : undefined,
        });
      } else
        await downloadApplicationStageDocument(
          applicationId,
          doc.id,
          doc.fileName,
        );
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };
  if (!documents.length) return null;
  return (
    <>
      <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-background">
        {documents.map((doc) => (
          <div
            key={doc.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:px-4"
          >
            <span className="flex h-10 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/8 text-primary">
              <FileText className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1 basis-[180px]">
              <p
                className="text-sm font-semibold leading-5 [overflow-wrap:anywhere]"
                dir="auto"
                title={doc.fileName}
              >
                {label(doc.stage)}
              </p>
              <p
                className="truncate text-xs text-muted-foreground"
                title={doc.fileName}
              >
                {doc.fileName}
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {doc.createdAt
                  ? formatDate(lang, doc.createdAt, {}, dateFormat)
                  : ""}
                {doc.sizeBytes
                  ? ` · ${Math.ceil(doc.sizeBytes / 1024)} KB`
                  : ""}
              </p>
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-2">
              {[
                "application/pdf",
                "image/jpeg",
                "image/png",
                "image/webp",
              ].includes(doc.mimeType ?? "") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 gap-1.5 rounded-lg px-3"
                  disabled={busy !== null}
                  onClick={() => void act(doc, true)}
                  aria-label={t("common.view") + " · " + doc.fileName}
                >
                  <Eye className="h-3.5 w-3.5" />
                  {t("common.view")}
                </Button>
              )}
              <Button
                size="sm"
                className="h-9 gap-1.5 rounded-lg px-3"
                disabled={busy !== null}
                onClick={() => void act(doc, false)}
                aria-label={t("common.download") + " · " + doc.fileName}
              >
                {busy === doc.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {t("common.download")}
              </Button>
            </div>
          </div>
        ))}
      </div>
      {dialog}
    </>
  );
}
