/**
 * The browser's canvas behind candidate encoding.
 *
 * Kept apart from `candidates.ts` so the decisions there stay testable in Node:
 * this file names `OffscreenCanvas`, `document` and `ImageData`, and only the
 * worker ever imports it. The review thumbnail is always WebP because the
 * presign route only admits that type for a `square_sm` variant; a browser that
 * cannot encode it is a failed candidate, not a PNG that the API would refuse.
 */

import {
  coverCrop,
  type CandidateEncoder,
  type EncodeSize,
  type EncodingChoice,
  type RgbaImage,
} from "./candidates";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Surface {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  context: Context2D;
  encode(type: string, quality: number): Promise<Blob>;
}

const createSurface = (width: number, height: number): Surface => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("the offscreen canvas has no 2d context");
    return {
      canvas,
      context,
      encode: (type, quality) => canvas.convertToBlob({ type, quality }),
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
    encode: (type, quality) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob) resolve(blob);
            else reject(new Error("the canvas could not encode the photo"));
          },
          type,
          quality,
        );
      }),
  };
};

/** Paint the decoded RGBA into a surface at the size the encoder asks for. */
const drawRgba = (
  surface: Surface,
  image: RgbaImage,
  width: number,
  height: number,
): void => {
  const source = createSurface(image.width, image.height);
  source.context.putImageData(
    new ImageData(image.data, image.width, image.height),
    0,
    0,
  );
  surface.context.drawImage(source.canvas, 0, 0, width, height);
};

const encodeSize = async (
  image: RgbaImage,
  size: EncodeSize,
  choice: EncodingChoice,
): Promise<Blob> => {
  const surface = createSurface(size.width, size.height);
  drawRgba(surface, image, size.width, size.height);
  const blob = await surface.encode(choice.type, choice.quality);
  if (choice.fallback === null || blob.type === choice.type) return blob;
  // convertToBlob/toBlob fall back to PNG themselves; anything else is made
  // explicit rather than staged with a type the signature does not cover.
  return blob.type === choice.fallback
    ? blob
    : surface.encode(choice.fallback, choice.quality);
};

export const browserCandidateEncoder: CandidateEncoder = {
  encode: encodeSize,

  thumbnail: async (image, size) => {
    const source = createSurface(image.width, image.height);
    source.context.putImageData(
      new ImageData(image.data, image.width, image.height),
      0,
      0,
    );
    const crop = coverCrop(image.width, image.height, size);
    const surface = createSurface(size, size);
    surface.context.drawImage(
      source.canvas,
      crop.sx,
      crop.sy,
      crop.width,
      crop.height,
      0,
      0,
      size,
      size,
    );
    const blob = await surface.encode("image/webp", 0.95);
    if (blob.type !== "image/webp") {
      throw new Error("this browser cannot encode a WebP thumbnail");
    }
    return blob;
  },
};

/** The fallback decode for a browser that still produced an `ImageBitmap`. */
export const bitmapToPixels = (bitmap: unknown): Promise<RgbaImage> => {
  const source = bitmap as { width?: unknown; height?: unknown };
  const width = typeof source.width === "number" ? source.width : 0;
  const height = typeof source.height === "number" ? source.height : 0;
  if (width <= 0 || height <= 0) {
    return Promise.reject(new Error("the image bitmap has no dimensions"));
  }
  const surface = createSurface(width, height);
  surface.context.drawImage(bitmap as CanvasImageSource, 0, 0);
  const pixels = surface.context.getImageData(0, 0, width, height);
  return Promise.resolve({ width, height, data: pixels.data });
};
