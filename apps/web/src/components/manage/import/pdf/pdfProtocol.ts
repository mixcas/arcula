/** The messages exchanged between the PDF import page and its module worker. */

import type { PdfCandidate } from "@arcula/shared";
import type { PdfCandidateUpload } from "./pdfPages";
import type { PdfScanUpload } from "./scanRender";
import type { PdfPageLines } from "./transcript";

export interface PdfExtractRequest {
  type: "extract";
  /** The file's bytes, transferred — the source PDF never leaves the tab. */
  bytes: ArrayBuffer;
}

export type PdfExtractResponse =
  /** Sent as soon as the document parses, before any page is read. */
  | { type: "pageCount"; pageCount: number }
  | {
      type: "progress";
      page: number;
      pageCount: number;
      /** Distinct candidate photos found so far. */
      candidates: number;
    }
  | {
      type: "done";
      transcript: string;
      /** Positioned text, which only the deterministic linker reads. */
      pageText: PdfPageLines[];
      /** Candidate metadata, exactly the analyze/presign shape. */
      candidates: PdfCandidate[];
      /** Each candidate's encoded original and `square_sm` thumbnail. */
      uploads: PdfCandidateUpload[];
      /** Each textless page's rendered JPEG, staged like a candidate. */
      scans: PdfScanUpload[];
      droppedCandidateCount: number;
      scannedPages: number[];
      pageCount: number;
    }
  | { type: "refused"; code: "too-many-pages"; pageCount: number }
  | { type: "error"; message: string };

/**
 * A refused or failed browser extraction. `code` is what the page switches on;
 * the message is for the person and follows the system-error shape.
 */
export type PdfExtractErrorCode = "too-many-pages" | "unreadable";

export class PdfExtractError extends Error {
  constructor(
    public readonly code: PdfExtractErrorCode,
    message: string,
    /** The page count, when one was read before the refusal. */
    public readonly pageCount?: number,
  ) {
    super(message);
    this.name = "PdfExtractError";
  }
}
