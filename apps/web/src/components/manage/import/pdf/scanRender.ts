/**
 * A textless page's render: the size, the encoding and the upload shape.
 *
 * A scanned page is read as a picture, so the browser paints the whole page to
 * a JPEG and stages it beside the candidate photos. The decisions live here —
 * free of pdf.js and of a canvas — so the page loop's classification and the
 * exact size it asks for are testable in Node; the browser adapter is
 * `scanRenderer.ts`.
 */

/** The long edge a page render is fitted to, in pixels. */
export const SCAN_LONG_EDGE_PX = 1600;

/** The one encoding a scan is staged as: JPEG, readable enough for vision. */
export const SCAN_ENCODING = {
  type: "image/jpeg",
  quality: 0.82,
} as const;

/** The pixel size and pdf.js scale a page is rendered at. */
export interface ScanRenderSize {
  width: number;
  height: number;
  /** The multiplier handed to `getViewport({ scale })`. */
  scale: number;
}

/**
 * Fit a page's long edge to `SCAN_LONG_EDGE_PX` without changing its shape.
 *
 * The floor is a maximum, not a target to shrink to: a tiny page is still
 * rendered at the same 1600 px long edge, because a scan read at its native
 * PDF point size (about 72 dpi) is too small for the model to read.
 */
export const scanRenderSize = (
  pageWidth: number,
  pageHeight: number,
): ScanRenderSize => {
  const longEdge = Math.max(pageWidth, pageHeight);
  const scale = longEdge > 0 ? SCAN_LONG_EDGE_PX / longEdge : 1;
  return {
    width: Math.max(1, Math.round(pageWidth * scale)),
    height: Math.max(1, Math.round(pageHeight * scale)),
    scale,
  };
};

/** What the worker posts and the service stages for one textless page. */
export interface PdfScanUpload {
  entryId: string;
  page: number;
  width: number;
  height: number;
  original: Blob;
}

/** The name a scan carries through presign and, once promoted, a photo row. */
export const scanName = (page: number): string => `Page ${page} scan`;

/**
 * The canvas seam: paint one page to a JPEG at the asked size.
 *
 * The page is pdf.js's opaque proxy, so the adapter narrows it; a fake in a
 * Node test only records the size. A rejected promise means this page's render
 * could not be produced, and the page loop leaves it unnamed rather than
 * aborting the whole import.
 */
export type ScanPageRenderer = (
  page: unknown,
  size: ScanRenderSize,
) => Promise<Blob>;
