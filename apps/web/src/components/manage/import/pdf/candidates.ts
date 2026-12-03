/**
 * Candidate photo decisions, kept free of pdf.js and of a canvas.
 *
 * The worker's adapter decodes each painted image to RGBA and hands the pages
 * here. Everything that decides what a candidate is — the short-side filter,
 * the content hash that collapses a photo repeated across pages, the full-page
 * flag that separates a scan from an artwork photo, the ranking under the
 * 300-candidate cap and the JPEG-versus-WebP choice — lives in this module as
 * a function over plain data.
 *
 * Canvas work is behind `CandidateEncoder`: the browser implementation lives
 * in `candidateEncoder.ts`, and the tests hand in a fake that only records
 * sizes. That is the same seam `photoPipeline.ts` uses, for the same reason:
 * jsdom has no 2D context, and a decision can be tested without one.
 *
 * Coordinates are the pageText coordinates: viewport space, origin top-left,
 * y growing down. The worker converts pdf.js's bottom-left user space before
 * calling in, so a candidate's `bounds` and a caption's box are comparable
 * without a second convention.
 */

import {
  MAX_IMAGE_BYTES,
  MAX_PDF_IMPORT_CANDIDATES,
  MIN_PDF_CANDIDATE_PX,
} from "@arcula/shared";

/** An image decoded to row-major RGBA pixels. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** A placement box in viewport space: origin top-left, y growing down. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One image as painted on a page, with the box it was painted into. */
export interface PaintedImage {
  image: RgbaImage;
  bounds: Box;
}

/** One page's paint and text facts, as the collector sees them. */
export interface PageImages {
  page: number;
  width: number;
  height: number;
  /** Whether the page carries enough extractable text to be a text page. */
  hasText: boolean;
  images: PaintedImage[];
}

/**
 * One distinct image, with every page it occurs on.
 *
 * `page`/`bounds` describe the first occurrence; `pages` lists each page once,
 * in reading order, so Review can filter the tray by page and the linker can
 * recognise a logo repeated on three or more pages.
 */
export interface UniqueCandidate {
  hash: string;
  image: RgbaImage;
  page: number;
  pages: number[];
  bounds: Box;
  width: number;
  height: number;
  fullPage: boolean;
}

/** The cap's outcome: what survived, and how many the cap left out. */
export interface CappedCandidates {
  kept: UniqueCandidate[];
  droppedCandidateCount: number;
}

/** The digest the *browser* uses; injectable so a test can be deterministic. */
export type PixelDigest = (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;

/** A rectangle of the source to draw: the `square_sm` cover crop. */
export interface CropBox {
  sx: number;
  sy: number;
  width: number;
  height: number;
}

/** The review thumbnail's edge, and the only variant a candidate stages. */
export const THUMBNAIL_SIZE = 400;

/** The long-edge ladder used when a candidate exceeds `MAX_IMAGE_BYTES`. */
const LONG_EDGE_STEPS = [4500, 3000] as const;

/** An image covering this much of a text page is flagged, never auto-assigned. */
const FULL_PAGE_COVERAGE = 0.85;

/** A repeated image becomes a logo at this many distinct pages. */
const LOGO_PAGE_THRESHOLD = 3;

/** Hex SHA-256 of a byte array, via the platform's WebCrypto. */
const sha256Hex: PixelDigest = async (bytes) => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
};

/** The pixel dimensions are part of the hash, so a resize is not a duplicate. */
const hashSource = (image: RgbaImage): Uint8Array<ArrayBuffer> => {
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  const bytes = new Uint8Array(header.length + image.data.length);
  bytes.set(header);
  bytes.set(image.data, header.length);
  return bytes;
};

/** SHA-256 over dimensions plus RGBA bytes. */
const hashImage = (
  image: RgbaImage,
  digest: PixelDigest = sha256Hex,
): Promise<string> => digest(hashSource(image));

/** A candidate must be at least 160 px on both sides. */
export const isCandidateSize = (image: {
  width: number;
  height: number;
}): boolean =>
  image.width >= MIN_PDF_CANDIDATE_PX && image.height >= MIN_PDF_CANDIDATE_PX;

/**
 * Whether an image covers at least 85% of the page's area, with the painted
 * box clamped to the page first: a PDF may paint an image past all four edges,
 * and the uncovered margin must not make a scan look like a photograph.
 */
export const isFullPageCoverage = (
  bounds: Box,
  page: { width: number; height: number },
): boolean => {
  if (page.width <= 0 || page.height <= 0) return false;
  const left = Math.max(0, bounds.x);
  const top = Math.max(0, bounds.y);
  const right = Math.min(page.width, bounds.x + bounds.width);
  const bottom = Math.min(page.height, bounds.y + bounds.height);
  const area = Math.max(0, right - left) * Math.max(0, bottom - top);
  return area >= page.width * page.height * FULL_PAGE_COVERAGE;
};

/** Working state for one document's incremental collection. */
export interface CollectState {
  byHash: Map<string, UniqueCandidate>;
  scannedPages: Set<number>;
}

export const createCollectState = (): CollectState => ({
  byHash: new Map(),
  scannedPages: new Set(),
});

/**
 * Add one page's painted images to the collection.
 *
 * A full-page image on a page with no text is a scan: it is recorded for the
 * scan-render seam (#397) and never becomes a candidate. The same image on a
 * text page is kept and flagged, so Review can show it without the linker
 * assigning it to a work. Identical pixels on later pages only add their page
 * to the existing candidate.
 */
export const collectPage = async (
  state: CollectState,
  page: PageImages,
  digest: PixelDigest = sha256Hex,
): Promise<void> => {
  // The page's own text decides whether it is a scan. A textless page is read
  // as a picture even when it paints no image object at all (a vector or a
  // blank), so it is recorded before the painted images are considered.
  if (!page.hasText) state.scannedPages.add(page.page);

  for (const painted of page.images) {
    if (!isCandidateSize(painted.image)) continue;
    const fullPage = isFullPageCoverage(painted.bounds, page);
    if (fullPage && !page.hasText) {
      state.scannedPages.add(page.page);
      continue;
    }

    const hash = await hashImage(painted.image, digest);
    const existing = state.byHash.get(hash);
    if (existing !== undefined) {
      if (!existing.pages.includes(page.page)) existing.pages.push(page.page);
      continue;
    }

    state.byHash.set(hash, {
      hash,
      image: painted.image,
      page: page.page,
      pages: [page.page],
      bounds: painted.bounds,
      width: painted.image.width,
      height: painted.image.height,
      fullPage,
    });
  }
};

export interface CollectOptions {
  digest?: PixelDigest;
}

export interface CollectedCandidates {
  candidates: UniqueCandidate[];
  scannedPages: number[];
}

/** Collect a whole document's pages. */
export const collectCandidates = async (
  pages: readonly PageImages[],
  options: CollectOptions = {},
): Promise<CollectedCandidates> => {
  const state = createCollectState();
  for (const page of pages) {
    await collectPage(state, page, options.digest);
  }
  return {
    candidates: [...state.byHash.values()],
    scannedPages: [...state.scannedPages].sort((left, right) => left - right),
  };
};

/** An image repeated on three or more pages is a logo, not an artwork photo. */
const isRepeatedLogo = (candidate: UniqueCandidate): boolean =>
  new Set(candidate.pages).size >= LOGO_PAGE_THRESHOLD;

const pixelArea = (candidate: UniqueCandidate): number =>
  candidate.width * candidate.height;

/**
 * Rank for the cap: artwork photos before repeated logos, then larger pixels
 * first, then reading order. The order is total and deterministic, so the same
 * document always keeps the same 300.
 */
export const rankCandidates = (
  candidates: readonly UniqueCandidate[],
): UniqueCandidate[] =>
  [...candidates].sort((left, right) => {
    const logo = Number(isRepeatedLogo(left)) - Number(isRepeatedLogo(right));
    if (logo !== 0) return logo;
    const area = pixelArea(right) - pixelArea(left);
    if (area !== 0) return area;
    if (left.page !== right.page) return left.page - right.page;
    if (left.bounds.y !== right.bounds.y) {
      return left.bounds.y - right.bounds.y;
    }
    if (left.bounds.x !== right.bounds.x) {
      return left.bounds.x - right.bounds.x;
    }
    return left.hash.localeCompare(right.hash);
  });

/** Keep the top `MAX_PDF_IMPORT_CANDIDATES` and report the rest. */
export const capCandidates = (
  ranked: readonly UniqueCandidate[],
): CappedCandidates => ({
  kept: ranked.slice(0, MAX_PDF_IMPORT_CANDIDATES),
  droppedCandidateCount: Math.max(0, ranked.length - MAX_PDF_IMPORT_CANDIDATES),
});

/** Any pixel below full alpha makes the image transparent. */
export const hasTransparency = (image: RgbaImage): boolean => {
  for (let index = 3; index < image.data.length; index += 4) {
    if (image.data[index] !== 255) return true;
  }
  return false;
};

/** The format and fallback a candidate's pixels call for. */
export interface EncodingChoice {
  type: "image/jpeg" | "image/webp";
  fallback: "image/png" | null;
  quality: number;
}

/**
 * Opaque pixels can lose nothing to JPEG's missing alpha; transparent pixels
 * must stay WebP, with PNG as the browser's own fallback when it cannot encode
 * WebP at all.
 */
export const chooseEncoding = (transparent: boolean): EncodingChoice =>
  transparent
    ? { type: "image/webp", fallback: "image/png", quality: 0.95 }
    : { type: "image/jpeg", fallback: null, quality: 0.95 };

/** One attempt: the size the encoder is asked to produce. */
export interface EncodeSize {
  width: number;
  height: number;
}

/**
 * The sizes to try, largest first: the source itself, then the long edge
 * capped at 4500 and at 3000. A source already below a step is never enlarged.
 */
export const encodeAttempts = (width: number, height: number): EncodeSize[] => {
  const attempts: EncodeSize[] = [{ width, height }];
  for (const edge of LONG_EDGE_STEPS) {
    const scale = edge / Math.max(width, height);
    if (scale >= 1) continue;
    const next = {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
    if (
      !attempts.some(
        (attempt) =>
          attempt.width === next.width && attempt.height === next.height,
      )
    ) {
      attempts.push(next);
    }
  }
  return attempts;
};

/** The canvas seam: encode a resized original, and a square review thumbnail. */
export interface CandidateEncoder {
  encode(
    image: RgbaImage,
    size: EncodeSize,
    choice: EncodingChoice,
  ): Promise<Blob>;
  thumbnail(image: RgbaImage, size: number): Promise<Blob>;
}

/** A kept candidate ready to stage and to describe on the analyze wire. */
export interface EncodedCandidate {
  original: Blob;
  thumbnail: Blob;
  contentType: string;
  width: number;
  height: number;
}

/**
 * Encode one kept candidate: the original at the first size under the byte
 * cap, then the review thumbnail. `null` means no attempt fit — the caller
 * drops that candidate and counts it.
 */
export const encodeCandidate = async (
  image: RgbaImage,
  encoder: CandidateEncoder,
): Promise<EncodedCandidate | null> => {
  const choice = chooseEncoding(hasTransparency(image));
  let chosen: { blob: Blob; width: number; height: number } | null = null;
  for (const size of encodeAttempts(image.width, image.height)) {
    const blob = await encoder.encode(image, size, choice);
    if (blob.size <= MAX_IMAGE_BYTES) {
      chosen = { blob, ...size };
      break;
    }
  }
  if (chosen === null) return null;

  const thumbnail = await encoder.thumbnail(image, THUMBNAIL_SIZE);
  return {
    original: chosen.blob,
    thumbnail,
    contentType: chosen.blob.type === "" ? choice.type : chosen.blob.type,
    width: chosen.width,
    height: chosen.height,
  };
};

/**
 * The square cover crop: the largest centred square of the source, expressed
 * in source pixels. Drawing it into a 400 × 400 surface is the review
 * thumbnail, with no letterboxing and no upscale beyond the thumbnail itself.
 */
export const coverCrop = (
  width: number,
  height: number,
  box: number,
): CropBox => {
  const scale = Math.max(box / width, box / height);
  const cropWidth = box / scale;
  const cropHeight = box / scale;
  return {
    sx: (width - cropWidth) / 2,
    sy: (height - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight,
  };
};
