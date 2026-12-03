/**
 * The browser's canvas behind a scanned page's render.
 *
 * Kept apart from `scanRender.ts` so the classification and the size decision
 * stay testable in Node: this file names `OffscreenCanvas` and pdf.js's render
 * call, and only the worker imports it. The worker always runs, so the canvas
 * is offscreen; the DOM fallback exists for a page-side caller that never
 * happens today but keeps this adapter usable outside the worker.
 */

import { SCAN_ENCODING, type ScanPageRenderer } from "./scanRender";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Surface {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  context: Context2D;
  encode(): Promise<Blob>;
}

const createSurface = (width: number, height: number): Surface => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("the offscreen canvas has no 2d context");
    return {
      canvas,
      context,
      encode: () => canvas.convertToBlob(SCAN_ENCODING),
    };
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("the canvas has no 2d context");
  return {
    canvas,
    context,
    encode: () =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Error("the canvas could not encode the scan"));
          },
          SCAN_ENCODING.type,
          SCAN_ENCODING.quality,
        );
      }),
  };
};

/** The part of pdf.js's page proxy a render uses. */
interface RenderablePage {
  getViewport(parameters: { scale: number }): unknown;
  render(parameters: {
    canvas: OffscreenCanvas | HTMLCanvasElement;
    viewport: unknown;
  }): { promise: Promise<void> };
}

/**
 * Paint one page and encode it as the scan JPEG.
 *
 * pdf.js takes the canvas and its own viewport; the canvas dimensions are our
 * rounded `ScanRenderSize`, so the render lands exactly on the pixels the
 * analyze payload declares. A blob the browser re-typed (anything but JPEG) is
 * refused rather than staged under a signature the presign did not cover.
 */
export const renderScanPage: ScanPageRenderer = async (page, size) => {
  const renderable = page as RenderablePage;
  const surface = createSurface(size.width, size.height);
  const viewport = renderable.getViewport({ scale: size.scale });
  await renderable.render({ canvas: surface.canvas, viewport }).promise;
  const blob = await surface.encode();
  if (blob.type !== SCAN_ENCODING.type) {
    throw new Error("this browser cannot encode a JPEG page render");
  }
  return blob;
};
