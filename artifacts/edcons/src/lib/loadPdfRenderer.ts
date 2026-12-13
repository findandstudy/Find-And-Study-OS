/** The worker and renderer are only needed after fetching a real PDF. */
export async function loadPdfRenderer(signal: AbortSignal) {
  signal.throwIfAborted();
  const renderer = await import("pdfjs-dist");
  signal.throwIfAborted();
  renderer.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  return renderer;
}
