/**
 * The `getDocument` options the extractor always uses.
 *
 * Kept in its own module, free of pdf.js, so a Node test can pin the two
 * flags and the worker topology without loading the parser.
 */
export interface PdfDocumentOptions {
  data: ArrayBuffer;
  /**
   * Both decoders off, deliberately. The research measured that a browser's
   * default `OffscreenCanvas`/`ImageDecoder` proxies can silently yield zero
   * image pixels (no throw), while Node does not reproduce it — so the flags
   * are pinned rather than left to the browser. The candidate photo read
   * depends on these same readable buffers.
   */
  isOffscreenCanvasSupported: boolean;
  isImageDecoderSupported: boolean;
}

/**
 * pdf.js v6 has no `disableWorker` option: `PDFWorker` either spawns a nested
 * worker or runs the message handler already installed on this worker's event
 * loop (`globalThis.pdfjsWorker`). `pdfExtract.worker.ts` installs that handler
 * before calling this, so the parse still stays off the main thread with no
 * second worker to keep in step.
 */
export const pdfDocumentOptions = (data: ArrayBuffer): PdfDocumentOptions => ({
  data,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
});
