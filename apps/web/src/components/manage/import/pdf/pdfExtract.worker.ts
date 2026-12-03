/**
 * The browser extraction worker: pdf.js reads the file off the main thread.
 *
 * `pdfjs-dist` is imported dynamically here, and only here, so the parser is a
 * separate chunk that the eager application graph never reaches. The worker
 * itself is created by `pdfExtractClient.ts`, which the PDF import page loads
 * lazily on the Next after a file is chosen.
 *
 * It reads text only in this slice. The `--- page N ---` markers, line order,
 * column pipes and running-header strip live in `transcript.ts`; this file is
 * the thin pdf.js adapter that supplies it positioned items.
 */

import { groupLines, stripRunningHeaders, buildTranscript } from "./transcript";
import type { PdfPageText, PdfTextItem } from "./transcript";
import { pdfDocumentOptions } from "./pdfDocumentOptions";
import { pdfPageLimitRefused } from "./pdfLimits";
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

/** pdf.js's item union also carries marked-content entries; keep text only. */
interface RawTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

const toTextItem = (raw: RawTextItem): PdfTextItem | null => {
  if (typeof raw.str !== "string" || raw.str.trim() === "") return null;
  const transform = Array.isArray(raw.transform) ? raw.transform : null;
  if (transform === null || !Number.isFinite(transform[4])) return null;
  return {
    str: raw.str,
    x: Number(transform[4]),
    y: Number(transform[5]),
    width: typeof raw.width === "number" ? raw.width : 0,
    height: typeof raw.height === "number" ? raw.height : 0,
  };
};

const readDocument = async (bytes: ArrayBuffer): Promise<void> => {
  const pdfjs = await import("pdfjs-dist");
  const task = pdfjs.getDocument(pdfDocumentOptions(bytes));
  const document = await task.promise;
  try {
    post({ type: "pageCount", pageCount: document.numPages });
    // The ceiling is judged as soon as the page count exists, before a page is
    // read: a refused file leaves no partial transcript behind and no job is
    // created for it.
    if (pdfPageLimitRefused(document.numPages)) {
      post({
        type: "refused",
        code: "too-many-pages",
        pageCount: document.numPages,
      });
      return;
    }

    const pages: PdfPageText[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const raw of content.items as RawTextItem[]) {
        const item = toTextItem(raw);
        if (item) items.push(item);
      }
      pages.push({
        page: pageNumber,
        width: viewport.width,
        height: viewport.height,
        items,
      });
      page.cleanup();
      post({
        type: "progress",
        page: pageNumber,
        pageCount: document.numPages,
      });
    }

    post({
      type: "done",
      transcript: buildTranscript(stripRunningHeaders(pages.map(groupLines))),
      pageCount: document.numPages,
    });
  } finally {
    await task.destroy();
  }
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
