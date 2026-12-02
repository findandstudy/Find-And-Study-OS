import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

// Works in both tsx/ESM and the production CJS bundle. No separate worker asset.
const moduleRequire = createRequire(typeof __filename === "string" ? __filename : import.meta.url);
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;

const workerSource = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  let parser;
  try {
    const { PDFParse } = require(workerData.parserModule);
    parser = new PDFParse({ data: new Uint8Array(workerData.pdf), isEvalSupported: false, maxImageSize: 16000000, canvasMaxAreaInBytes: 64000000 });
    const info = await parser.getInfo({ first: 1, parsePageInfo: true });
    const page = info.pages[0];
    if (!page || !Number.isFinite(page.width) || !Number.isFinite(page.height)
      || page.width <= 0 || page.height <= 0) throw new Error('Invalid page size');
    // Bound both canvas dimensions, including very tall/wide PDF pages.
    const width = 512 * page.width / Math.max(page.width, page.height);
    if (width < 1 || 512 * page.height / Math.max(page.width, page.height) < 1)
      throw new Error('Invalid page aspect ratio');
    const result = await parser.getScreenshot({ first: 1, desiredWidth: width,
      imageBuffer: true, imageDataUrl: false });
    const image = result.pages[0]?.data;
    if (!image?.byteLength || image.byteLength > workerData.maxOutputBytes)
      throw new Error('Invalid rendered size');
    parentPort.postMessage(image);
  } catch {
    parentPort.postMessage(null);
  } finally {
    if (parser) await parser.destroy().catch(() => {});
  }
})().catch(() => parentPort.postMessage(null));
`;

/** Must be called inside thumbnail admission; never caches a failed render. */
export async function renderPortablePdfPhoto(pdf: Buffer): Promise<Buffer | null> {
  if (!pdf.length || pdf.length > MAX_PDF_BYTES) return null;
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    worker = new Worker(workerSource, {
      eval: true,
      execArgv: [],
      workerData: { pdf, parserModule: moduleRequire.resolve("pdf-parse"), maxOutputBytes: MAX_OUTPUT_BYTES },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    return await new Promise<Buffer | null>(resolve => {
      timeout = setTimeout(() => resolve(null), 20_000);
      worker!.once("message", image => resolve(image instanceof Uint8Array
        && image.byteLength > 0 && image.byteLength <= MAX_OUTPUT_BYTES ? Buffer.from(image) : null));
      worker!.once("error", () => resolve(null));
      worker!.once("exit", () => resolve(null));
    });
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
    // Await termination before releasing the caller's admission reservation.
    if (worker) await worker.terminate().catch(() => {});
  }
}
