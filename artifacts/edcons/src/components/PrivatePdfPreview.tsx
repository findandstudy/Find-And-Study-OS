import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { runBoundedPdfPreview } from "@/lib/pdfPreviewRuntime";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

/** Only locally fetched, authorized blobs enter this viewer. No embedded PDF scripts. */
export default function PrivatePdfPreview({
  data,
  name,
  targetPage,
}: {
  data?: ArrayBuffer;
  name: string;
  targetPage?: number;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const doc = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState(0),
    [page, setPage] = useState(1);
  const [busy, setBusy] = useState(true),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let loading: ReturnType<typeof pdfjs.getDocument> | undefined;
    setPages(0);
    setPage(1);
    setFailed(false);
    setBusy(true);
    void runBoundedPdfPreview(
      data?.byteLength,
      controller.signal,
      async (signal) => {
        if (!data?.byteLength) throw Error("Private PDF data required");
        if (signal.aborted) return;
        loading = pdfjs.getDocument({ data: data.slice(0) });
        const destroy = () => {
          void loading?.destroy().catch(() => undefined);
        };
        signal.addEventListener("abort", destroy, { once: true });
        try {
          const pdf = await loading.promise;
          if (signal.aborted) return;
          doc.current = pdf;
          setPages(pdf.numPages);
        } finally {
          signal.removeEventListener("abort", destroy);
        }
      },
    ).catch(() => {
      if (!controller.signal.aborted) {
        setFailed(true);
        setBusy(false);
      }
    });
    return () => {
      controller.abort();
      doc.current = null;
      void loading?.destroy().catch(() => undefined);
    };
  }, [data]);
  useEffect(() => {
    if (pages && targetPage && targetPage <= pages) setPage(targetPage);
  }, [pages, targetPage]);
  useEffect(() => {
    const pdf = doc.current,
      el = canvas.current;
    if (!pdf || !el || !pages) return;
    const controller = new AbortController();
    setBusy(true);
    setFailed(false);
    void runBoundedPdfPreview(null, controller.signal, async (signal) => {
      const item = await pdf.getPage(page);
      if (signal.aborted) return;
      const original = item.getViewport({ scale: 1 });
      const viewport = item.getViewport({
        scale: Math.min(1.5, 1600 / original.width, 2400 / original.height),
      });
      el.width = Math.ceil(viewport.width);
      el.height = Math.ceil(viewport.height);
      const ctx = el.getContext("2d");
      if (!ctx) throw Error("Canvas unavailable");
      const render = item.render({ canvas: el, canvasContext: ctx, viewport });
      const cancel = () => render.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await render.promise;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      if (!signal.aborted) setBusy(false);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setFailed(true);
        setBusy(false);
      }
    });
    return () => controller.abort();
  }, [page, pages]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-center gap-3 border-b bg-background p-2">
        <Button
          variant="outline"
          size="icon"
          disabled={busy || page <= 1}
          onClick={() => setPage((p) => p - 1)}
          aria-label={t("common.previous")}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm tabular-nums" aria-live="polite">
          {pages ? `${page} / ${pages}` : t("common.loading")}
        </span>
        <Button
          variant="outline"
          size="icon"
          disabled={busy || page >= pages}
          onClick={() => setPage((p) => p + 1)}
          aria-label={t("common.next")}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <div className="relative flex-1 overflow-auto p-3">
        {busy && (
          <p role="status" className="text-center text-sm">
            {t("common.loading")}
          </p>
        )}
        {failed && (
          <p role="alert" className="text-center text-sm text-destructive">
            {t("common.error")}
          </p>
        )}
        <canvas
          ref={canvas}
          role="img"
          aria-label={name}
          className={`mx-auto h-auto max-w-full bg-white shadow-sm ${busy || failed ? "hidden" : ""}`}
        />
      </div>
    </div>
  );
}
