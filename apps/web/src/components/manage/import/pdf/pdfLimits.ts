import { MAX_PDF_IMPORT_BYTES, MAX_PDF_IMPORT_PAGES } from "@arcula/shared";
import type { FileRejection } from "@mantine/dropzone";

/**
 * The hard page ceiling, as a predicate both the worker and the browser side
 * can ask. The cap itself lives in `@arcula/shared` so the API's create schema
 * and this refusal cannot drift.
 *
 * A page count is only knowable after `getDocument` has parsed the file, so
 * this is checked before any page is read, and a refused file never creates a
 * job: the browser has done no partial work to keep.
 */
export const pdfPageLimitRefused = (pageCount: number): boolean =>
  pageCount > MAX_PDF_IMPORT_PAGES;

/** The file facts the step-one guard judges. */
export interface PdfFileFacts {
  name: string;
  type: string;
  size: number;
}

/**
 * Step one's synchronous refusal. The Dropzone's `accept` and `maxSize` are the
 * same rules at the control, but the page asks this before holding the file so
 * a programmatic drop cannot slip a non-PDF or an over-cap file past the UI.
 *
 * Type is accepted on the MIME or the extension — operating systems disagree
 * about what a PDF's `type` is, and the extension is what a person can see. The
 * byte cap is inclusive: a file may be exactly 350 MiB.
 */
export const pdfFileRefusal = (file: PdfFileFacts): string | null => {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf) {
    return "That file is not a PDF. Choose a .pdf file.";
  }
  if (file.size > MAX_PDF_IMPORT_BYTES) {
    return `That file is larger than ${MAX_PDF_IMPORT_BYTES / (1024 * 1024)} MB. Choose a smaller PDF.`;
  }
  return null;
};

/** The dropzone's rejection codes → the sentence a person reads. */
export const pdfRejectionMessage = (
  rejections: readonly FileRejection[],
): string => {
  const codes = new Set(
    rejections.flatMap((rejection) =>
      rejection.errors.map((error) => error.code),
    ),
  );
  if (codes.has("file-too-large")) {
    return `That file is larger than ${MAX_PDF_IMPORT_BYTES / (1024 * 1024)} MB. Choose a smaller PDF.`;
  }
  if (codes.has("file-invalid-type")) {
    return "That file is not a PDF. Choose a .pdf file.";
  }
  return "That file could not be read. Choose a .pdf file.";
};
