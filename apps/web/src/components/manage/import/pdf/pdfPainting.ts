/**
 * The pdf.js painting adapter: operator list → image bytes and placement.
 *
 * pdf.js's canvas renderer would draw these; the importer only needs the
 * pixels and the box they were painted into. The operator list gives both: a
 * `paintImageXObject` op names an object resolved through `page.objs`, and the
 * current transformation matrix turns the unit square the image fills into a
 * box on the page. This module walks that list, tracks save/restore/transform,
 * and converts every corner to viewport space with the same `getViewport` the
 * text adapter uses.
 *
 * Nothing here imports pdf.js. The worker passes the module's operator
 * constants and an object lookup; the test passes a literal operator list.
 * That is the whole seam: pdf.js internals are not under test.
 */

import type { Box, RgbaImage } from "./candidates";

/** pdf.js's `ImageKind` values; the decoder reads them from the raw object. */
const GRAYSCALE_1BPP = 1;
const RGB_24BPP = 2;
const RGBA_32BPP = 3;

/** One image as the operator list and `page.objs` expose it. */
export interface RawImageData {
  width?: unknown;
  height?: unknown;
  kind?: unknown;
  data?: unknown;
  bitmap?: unknown;
}

/** The browser's answer for an `ImageBitmap`; absent in Node. */
export type BitmapToPixels = (bitmap: unknown) => Promise<RgbaImage>;

const positiveInteger = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;

const asBytes = (value: unknown): Uint8Array | null => {
  if (value instanceof Uint8Array || value instanceof Uint8ClampedArray) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
};

/**
 * Decode one pdf.js image descriptor to RGBA.
 *
 * With `isOffscreenCanvasSupported` and `isImageDecoderSupported` both off,
 * pdf.js hands raw buffers: RGBA, RGB or 1-bit grey. A browser that still
 * produces an `ImageBitmap` is decoded through the injected canvas, and a
 * shape this module does not recognise is refused rather than mis-read.
 */
export const decodePaintedImage = async (
  raw: RawImageData,
  bitmapToPixels?: BitmapToPixels,
): Promise<RgbaImage | null> => {
  const width = positiveInteger(raw.width);
  const height = positiveInteger(raw.height);
  if (width === null || height === null) return null;

  if (raw.bitmap) {
    return bitmapToPixels ? bitmapToPixels(raw.bitmap) : null;
  }

  const bytes = asBytes(raw.data);
  if (bytes === null) return null;
  const pixels = width * height;

  if (raw.kind === RGBA_32BPP || bytes.length === pixels * 4) {
    if (bytes.length < pixels * 4) return null;
    // pdf.js may release the object's buffer after `page.cleanup()`, and this
    // slice holds the pixels until every page has been read for dedupe.
    const data = new Uint8ClampedArray(pixels * 4);
    data.set(bytes.subarray(0, pixels * 4));
    return { width, height, data };
  }

  if (raw.kind === RGB_24BPP || bytes.length === pixels * 3) {
    if (bytes.length < pixels * 3) return null;
    const data = new Uint8ClampedArray(pixels * 4);
    for (let pixel = 0; pixel < pixels; pixel++) {
      const source = pixel * 3;
      const target = pixel * 4;
      data[target] = bytes[source] ?? 0;
      data[target + 1] = bytes[source + 1] ?? 0;
      data[target + 2] = bytes[source + 2] ?? 0;
      data[target + 3] = 255;
    }
    return { width, height, data };
  }

  if (
    raw.kind === GRAYSCALE_1BPP ||
    bytes.length === Math.ceil(width / 8) * height
  ) {
    const rowBytes = Math.ceil(width / 8);
    if (bytes.length < rowBytes * height) return null;
    const data = new Uint8ClampedArray(pixels * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = (bytes[y * rowBytes + (x >> 3)] ?? 0) & (0x80 >> (x & 7));
        const tone = bit === 0 ? 0 : 255;
        const target = (y * width + x) * 4;
        data[target] = tone;
        data[target + 1] = tone;
        data[target + 2] = tone;
        data[target + 3] = 255;
      }
    }
    return { width, height, data };
  }

  return null;
};

/** The operator numbers the walk needs, named so the module stays pdf.js-free. */
export interface OperatorConstants {
  save: number;
  restore: number;
  transform: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
}

/** The subset of `PDFOperatorList` the walk reads. */
export interface PaintingOperatorList {
  fnArray: readonly number[];
  argsArray: readonly unknown[][];
}

/** The subset of `PageViewport` the walk reads. */
export interface PlacementViewport {
  width: number;
  height: number;
  convertToViewportPoint(x: number, y: number): [number, number] | number[];
}

/** One image placed on a page, before decoding. */
export interface PaintedRawImage {
  raw: RawImageData;
  bounds: Box;
}

type Matrix = readonly [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Canvas-style matrix concatenation: `current` then `next`. */
const concatenate = (current: Matrix, next: Matrix): Matrix => [
  current[0] * next[0] + current[2] * next[1],
  current[1] * next[0] + current[3] * next[1],
  current[0] * next[2] + current[2] * next[3],
  current[1] * next[2] + current[3] * next[3],
  current[0] * next[4] + current[2] * next[5] + current[4],
  current[1] * next[4] + current[3] * next[5] + current[5],
];

const matrixOf = (args: unknown): Matrix | null => {
  if (!Array.isArray(args) || args.length < 6) return null;
  const values = args.slice(0, 6).map((value) => Number(value));
  return values.every((value) => Number.isFinite(value))
    ? (values as unknown as Matrix)
    : null;
};

/**
 * The box an image fills: pdf.js paints the image into the unit square of the
 * current user space, so the four corners are that square transformed by the
 * matrix and then converted to the viewport.
 */
const boundsOf = (matrix: Matrix, viewport: PlacementViewport): Box => {
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].map(([x, y]) => {
    const userX = matrix[0] * (x ?? 0) + matrix[2] * (y ?? 0) + matrix[4];
    const userY = matrix[1] * (x ?? 0) + matrix[3] * (y ?? 0) + matrix[5];
    const point = viewport.convertToViewportPoint(userX, userY);
    return { x: point[0] ?? 0, y: point[1] ?? 0 };
  });
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    x: left,
    y: top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  };
};

/**
 * Walk the operator list in paint order and answer every image with the box it
 * was painted into. A save/restore pair brackets a placement, so the matrix is
 * a stack; `paintImageXObject` resolves through the caller's lookup and an
 * unresolved object is skipped, never guessed.
 */
export const paintedImageOps = async (
  list: PaintingOperatorList,
  viewport: PlacementViewport,
  constants: OperatorConstants,
  lookupImage: (objId: string) => Promise<RawImageData | null>,
): Promise<PaintedRawImage[]> => {
  const images: PaintedRawImage[] = [];
  const stack: Matrix[] = [];
  let current: Matrix = IDENTITY;

  for (let index = 0; index < list.fnArray.length; index++) {
    const fn = list.fnArray[index];
    const args = list.argsArray[index] ?? [];

    if (fn === constants.save) {
      stack.push(current);
      continue;
    }
    if (fn === constants.restore) {
      current = stack.pop() ?? IDENTITY;
      continue;
    }
    if (fn === constants.paintFormXObjectBegin) {
      stack.push(current);
      const formMatrix = matrixOf(args[0]);
      if (formMatrix !== null) current = concatenate(current, formMatrix);
      continue;
    }
    if (fn === constants.paintFormXObjectEnd) {
      current = stack.pop() ?? IDENTITY;
      continue;
    }
    if (fn === constants.transform) {
      const next = matrixOf(args);
      if (next !== null) current = concatenate(current, next);
      continue;
    }
    if (fn === constants.paintImageXObject) {
      const objId = args[0];
      if (typeof objId !== "string") continue;
      const raw = await lookupImage(objId);
      if (raw !== null) {
        images.push({ raw, bounds: boundsOf(current, viewport) });
      }
      continue;
    }
    if (fn === constants.paintInlineImageXObject) {
      const raw = args[0];
      if (typeof raw === "object" && raw !== null) {
        images.push({ raw, bounds: boundsOf(current, viewport) });
      }
    }
  }

  return images;
};
