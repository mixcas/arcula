/**
 * The page-side half of browser extraction: one module worker, one promise.
 *
 * This module is imported lazily by `PdfImportPage` (inside the read step), so
 * the `new Worker` below is never constructed while the page renders — which
 * also keeps jsdom component tests free of a `Worker` global. The worker itself
 * dynamically imports `pdfjs-dist`; this file never does.
 */

import { pdfPageLimitRefused } from "./pdfLimits";
import {
  PdfExtractError,
  type PdfExtractRequest,
  type PdfExtractResponse,
} from "./pdfProtocol";
import type { PdfCandidate } from "@arcula/shared";
import type { PdfCandidateUpload } from "./pdfPages";
import type { PdfScanUpload } from "./scanRender";
import type { PdfPageLines } from "./transcript";

export interface PdfExtraction {
  transcript: string;
  pageCount: number;
  pageText: PdfPageLines[];
  candidates: PdfCandidate[];
  uploads: PdfCandidateUpload[];
  scans: PdfScanUpload[];
  droppedCandidateCount: number;
  scannedPages: number[];
}

export interface PdfExtractionProgress {
  page: number;
  pageCount: number;
  candidates: number;
}

/**
 * Extract every page's text in a dedicated module worker.
 *
 * The page count arrives before any page is read and is judged here as well as
 * in the worker, so an over-150-page file is refused before a job exists. A
 * worker failure becomes a typed error; the file's bytes are transferred, not
 * copied, and are the only thing that ever crosses into the parser.
 */
export const extractPdf = (
  file: File,
  onProgress?: (progress: PdfExtractionProgress) => void,
): Promise<PdfExtraction> =>
  new Promise<PdfExtraction>((resolve, reject) => {
    const worker = new Worker(
      new URL("./pdfExtract.worker.ts", import.meta.url),
      { type: "module" },
    );

    let settled = false;
    const fail = (error: PdfExtractError): void => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(error);
    };
    const succeed = (result: PdfExtraction): void => {
      if (settled) return;
      settled = true;
      worker.terminate();
      resolve(result);
    };

    worker.onmessage = (event: MessageEvent<PdfExtractResponse>): void => {
      const message = event.data;
      switch (message.type) {
        case "pageCount":
          if (pdfPageLimitRefused(message.pageCount)) {
            fail(
              new PdfExtractError(
                "too-many-pages",
                `This PDF has ${message.pageCount} pages`,
                message.pageCount,
              ),
            );
          }
          return;
        case "progress":
          if (!settled) {
            onProgress?.({
              page: message.page,
              pageCount: message.pageCount,
              candidates: message.candidates,
            });
          }
          return;
        case "done":
          succeed({
            transcript: message.transcript,
            pageCount: message.pageCount,
            pageText: message.pageText,
            candidates: message.candidates,
            uploads: message.uploads,
            scans: message.scans,
            droppedCandidateCount: message.droppedCandidateCount,
            scannedPages: message.scannedPages,
          });
          return;
        case "refused":
          fail(
            new PdfExtractError(
              "too-many-pages",
              `This PDF has ${message.pageCount} pages`,
              message.pageCount,
            ),
          );
          return;
        case "error":
          fail(
            new PdfExtractError("unreadable", "The document could not be read"),
          );
          return;
      }
    };

    worker.onerror = (): void => {
      fail(new PdfExtractError("unreadable", "The document could not be read"));
    };

    void file.arrayBuffer().then(
      (bytes) => {
        if (settled) return;
        const request: PdfExtractRequest = { type: "extract", bytes };
        worker.postMessage(request, [bytes]);
      },
      () => {
        fail(
          new PdfExtractError("unreadable", "The document could not be read"),
        );
      },
    );
  });
