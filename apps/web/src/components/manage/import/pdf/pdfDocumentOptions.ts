/**
 * The `getDocument` options the extractor always uses.
 *
 * Kept in its own module, free of pdf.js, so a Node test can pin the two
 * flags and the worker topology without loading the parser.
 */
export interface PdfDocumentOptions {
  data: ArrayBuffer;
  /**
   * Run pdf.js on this dedicated Web Worker's event loop instead of spawning
   * pdf.js's own nested worker. One worker by construction: the 350 MB parse
   * still never touches the main thread, and the bundle has no second worker
   * entry to keep in step.
   */
  disableWorker: boolean;
  /**
   * Both decoders off, deliberately. The research measured that a browser's
   * default `OffscreenCanvas`/`ImageDecoder` proxies can silently yield zero
   * image pixels (no throw), while Node does not reproduce it — so the flags
   * are pinned rather than left to the browser. This slice reads text only;
   * when candidate photos arrive they depend on these same readable buffers.
   */
  isOffscreenCanvasSupported: boolean;
  isImageDecoderSupported: boolean;
}

export const pdfDocumentOptions = (data: ArrayBuffer): PdfDocumentOptions => ({
  data,
  disableWorker: true,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
});
