/**
 * The browser extraction worker: pdf.js reads the file off the main thread.
 *
 * `pdfjs-dist` is imported dynamically here, and only here, so the parser is a
 * separate chunk that the eager application graph never reaches. The worker
 * itself is created by `pdfExtractClient.ts`, which the PDF import page loads
 * lazily on the Next after a file is chosen.
 *
 * The read itself lives in `pdfPages.ts`: positioned text first, then the
 * painted images on the same page, with the canvas kept behind an injected
 * encoder. This file is the thin adapter that supplies pdf.js and the browser,
 * and posts progress after each page.
 */

import { browserCandidateEncoder, bitmapToPixels } from "./candidateEncoder";
import { readPdfDocument } from "./pdfPages";
import { renderScanPage } from "./scanRenderer";
import type { PdfExtractRequest, PdfExtractResponse } from "./pdfProtocol";

/**
 * The worker's own scope, narrowed to the two members used. The app's
 * TypeScript lib is DOM, not WebWorker: the structural alias is that gap,
 * once, instead of a second tsconfig for one file.
 */
interface WorkerScope {
  postMessage(message: PdfExtractResponse): void;
  onmessage: ((event: MessageEvent<PdfExtractRequest>) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;

const post = (message: PdfExtractResponse): void => {
  scope.postMessage(message);
};

const readDocument = async (bytes: ArrayBuffer): Promise<void> => {
  const pdfjs = await import("pdfjs-dist");
  // pdf.js v6 has no `disableWorker` option. Installing its message handler on
  // this worker's own event loop is what keeps the parse to one worker: the
  // library then uses the fake-worker path instead of spawning a nested one.
  const { WorkerMessageHandler } =
    await import("pdfjs-dist/build/pdf.worker.mjs");
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = {
    WorkerMessageHandler,
  };
  const outcome = await readPdfDocument(pdfjs, bytes, {
    encoder: browserCandidateEncoder,
    renderScan: renderScanPage,
    bitmapToPixels,
    onPage: (progress) => {
      post({ type: "progress", ...progress });
    },
  });

  if (outcome.kind === "too-many-pages") {
    post({
      type: "refused",
      code: "too-many-pages",
      pageCount: outcome.pageCount,
    });
    return;
  }

  post({
    type: "done",
    transcript: outcome.transcript,
    pageText: outcome.pageText,
    candidates: outcome.candidates,
    uploads: outcome.uploads,
    scans: outcome.scans,
    droppedCandidateCount: outcome.droppedCandidateCount,
    scannedPages: outcome.scannedPages,
    pageCount: outcome.pageCount,
  });
};

scope.onmessage = (event: MessageEvent<PdfExtractRequest>): void => {
  const request = event.data;
  if (request.type !== "extract") return;
  void readDocument(request.bytes).catch((error: unknown) => {
    post({
      type: "error",
      message:
        error instanceof Error && error.message !== ""
          ? error.message
          : "The document could not be read",
    });
  });
};
