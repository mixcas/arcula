import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  MAX_PDF_IMPORT_CANDIDATES,
  MIN_PDF_CANDIDATE_PX,
} from "@arcula/shared";
import {
  THUMBNAIL_SIZE,
  capCandidates,
  chooseEncoding,
  collectCandidates,
  coverCrop,
  encodeAttempts,
  encodeCandidate,
  hasTransparency,
  isCandidateSize,
  isFullPageCoverage,
  rankCandidates,
  type CandidateEncoder,
  type PageImages,
  type RgbaImage,
  type UniqueCandidate,
} from "@/components/manage/import/pdf/candidates";

/**
 * The candidate photo decisions, as pure functions.
 *
 * Every rule here is our own: pdf.js hands over pixels and a placement box,
 * and these functions decide what is a photograph, which repeats are one
 * photo, what the cap keeps and how the kept bytes are encoded. The canvas is
 * an injected encoder, so no test needs a real one.
 */

const image = (
  width: number,
  height: number,
  fill: number,
  alpha = 255,
): RgbaImage => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = fill;
    data[index + 1] = fill;
    data[index + 2] = fill;
    data[index + 3] = alpha;
  }
  return { width, height, data };
};

const page = (overrides: Partial<PageImages> = {}): PageImages => ({
  page: 1,
  width: 612,
  height: 792,
  hasText: true,
  images: [],
  ...overrides,
});

const painted = (
  source: RgbaImage,
  bounds = { x: 0, y: 0, width: 10, height: 10 },
) => ({
  image: source,
  bounds,
});

const blobOf = (size: number, type: string): Blob => {
  const blob = new Blob([new Uint8Array(1)], { type });
  Object.defineProperty(blob, "size", { value: size });
  return blob;
};

const fakeEncoder = (
  sizes: readonly number[],
  type = "image/jpeg",
): CandidateEncoder & { encoded: { width: number; height: number }[] } => {
  const encoded: { width: number; height: number }[] = [];
  return {
    encoded,
    encode: (_image, size) => {
      encoded.push(size);
      const next = sizes[encoded.length - 1] ?? 1;
      return Promise.resolve(blobOf(next, type));
    },
    thumbnail: () => Promise.resolve(blobOf(1, "image/webp")),
  };
};

const synthetic = (
  index: number,
  overrides: Partial<UniqueCandidate> = {},
): UniqueCandidate => ({
  hash: `hash-${index}`,
  image: image(2, 2, index),
  page: 1,
  pages: [1],
  bounds: { x: 0, y: 0, width: 2, height: 2 },
  width: 2,
  height: 2,
  fullPage: false,
  ...overrides,
});

describe("the candidate size filter", () => {
  it("keeps exactly 160 px on the short side and drops 159", () => {
    expect(isCandidateSize({ width: MIN_PDF_CANDIDATE_PX, height: 900 })).toBe(
      true,
    );
    expect(
      isCandidateSize({ width: MIN_PDF_CANDIDATE_PX - 1, height: 900 }),
    ).toBe(false);
    expect(isCandidateSize({ width: 900, height: MIN_PDF_CANDIDATE_PX })).toBe(
      true,
    );
  });

  it("drops a small icon from the collected set", async () => {
    const { candidates } = await collectCandidates([
      page({
        images: [painted(image(159, 400, 1)), painted(image(160, 400, 2))],
      }),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.width).toBe(160);
  });
});

describe("hash dedupe", () => {
  it("keeps one photo for identical pixels and records every page", async () => {
    const same = image(200, 200, 9);
    const { candidates } = await collectCandidates([
      page({ page: 1, images: [painted(same)] }),
      page({ page: 2, images: [painted(image(200, 200, 8))] }),
      page({ page: 3, images: [painted(same)] }),
    ]);

    expect(candidates).toHaveLength(2);
    const repeated = candidates.find((candidate) => candidate.image === same);
    expect(repeated?.pages).toEqual([1, 3]);
    expect(repeated?.page).toBe(1);
  });

  it("does not merge different pixels that happen to share dimensions", async () => {
    const { candidates } = await collectCandidates([
      page({
        images: [painted(image(200, 200, 1)), painted(image(200, 200, 2))],
      }),
    ]);

    expect(candidates).toHaveLength(2);
  });

  it("marks a logo repeated on three pages with every occurrence page", async () => {
    const logo = image(220, 220, 4);
    const { candidates } = await collectCandidates([
      page({ page: 1, images: [painted(logo)] }),
      page({ page: 2, images: [painted(logo)] }),
      page({ page: 3, images: [painted(logo)] }),
    ]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.pages).toEqual([1, 2, 3]);
  });
});

describe("full-page images and scans", () => {
  it("flags a full-page image on a text page instead of dropping it", async () => {
    const { candidates, scannedPages } = await collectCandidates([
      page({
        hasText: true,
        images: [
          painted(image(500, 500, 1), {
            x: 0,
            y: 0,
            width: 612,
            height: 792,
          }),
        ],
      }),
    ]);

    expect(scannedPages).toEqual([]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.fullPage).toBe(true);
  });

  it("drops a full-page image on a page with no text and records the scan", async () => {
    const { candidates, scannedPages } = await collectCandidates([
      page({
        page: 2,
        hasText: false,
        images: [
          painted(image(500, 500, 1), {
            x: 0,
            y: 0,
            width: 612,
            height: 792,
          }),
        ],
      }),
    ]);

    expect(candidates).toEqual([]);
    expect(scannedPages).toEqual([2]);
  });

  it("uses 85% of the clamped page area as the full-page line", () => {
    const almost = { x: 0, y: 0, width: 612, height: 792 * 0.849 };
    const enough = { x: 0, y: 0, width: 612, height: 792 * 0.851 };

    expect(isFullPageCoverage(almost, { width: 612, height: 792 })).toBe(false);
    expect(isFullPageCoverage(enough, { width: 612, height: 792 })).toBe(true);
    // An image painted past the page edge is clamped, never counted twice.
    expect(
      isFullPageCoverage(
        { x: -200, y: -200, width: 1200, height: 1600 },
        { width: 612, height: 792 },
      ),
    ).toBe(true);
  });
});

describe("ranking and the 300-candidate cap", () => {
  it("orders by pixel area, demotes a logo, and reports what the cap dropped", () => {
    const candidates = Array.from(
      { length: MAX_PDF_IMPORT_CANDIDATES + 5 },
      (_, index) =>
        synthetic(index, {
          width: 100 + index,
          height: 100 + index,
          page: index + 1,
          pages: [index + 1],
        }),
    );
    const logo = synthetic(999, {
      width: 4000,
      height: 4000,
      pages: [1, 2, 3],
    });
    const ranked = rankCandidates([...candidates, logo]);
    const { kept, droppedCandidateCount } = capCandidates(ranked);

    expect(ranked[0]?.width).toBe(404);
    expect(kept).toHaveLength(MAX_PDF_IMPORT_CANDIDATES);
    expect(droppedCandidateCount).toBe(6);
    expect(kept.some((candidate) => candidate.hash === logo.hash)).toBe(false);
    expect(kept[0]?.hash).toBe(`hash-${MAX_PDF_IMPORT_CANDIDATES + 4}`);
  });
});

describe("encoding", () => {
  it("chooses JPEG for opaque pixels and WebP with PNG fallback for transparency", () => {
    expect(hasTransparency(image(10, 10, 255))).toBe(false);
    expect(chooseEncoding(false)).toEqual({
      type: "image/jpeg",
      fallback: null,
      quality: 0.95,
    });

    const transparent = image(10, 10, 255, 0);
    expect(hasTransparency(transparent)).toBe(true);
    expect(chooseEncoding(true)).toEqual({
      type: "image/webp",
      fallback: "image/png",
      quality: 0.95,
    });
  });

  it("steps the long edge down to 4500 then 3000 only when needed", () => {
    expect(encodeAttempts(2000, 1200)).toEqual([{ width: 2000, height: 1200 }]);
    expect(encodeAttempts(6000, 3000)).toEqual([
      { width: 6000, height: 3000 },
      { width: 4500, height: 2250 },
      { width: 3000, height: 1500 },
    ]);
  });

  it("re-encodes at 4500 then 3000 while the blob exceeds the shared cap", async () => {
    const encoder = fakeEncoder([MAX_IMAGE_BYTES + 1, MAX_IMAGE_BYTES + 1, 64]);

    const encoded = await encodeCandidate(image(6000, 3000, 3), encoder);

    expect(encoder.encoded).toEqual([
      { width: 6000, height: 3000 },
      { width: 4500, height: 2250 },
      { width: 3000, height: 1500 },
    ]);
    expect(encoded?.width).toBe(3000);
    expect(encoded?.original.size).toBe(64);
  });

  it("stops at the first attempt that fits", async () => {
    const encoder = fakeEncoder([MAX_IMAGE_BYTES]);

    const encoded = await encodeCandidate(image(6000, 3000, 3), encoder);

    expect(encoder.encoded).toEqual([{ width: 6000, height: 3000 }]);
    expect(encoded?.width).toBe(6000);
  });

  it("refuses a candidate no attempt can bring under the cap", async () => {
    const encoder = fakeEncoder([
      MAX_IMAGE_BYTES + 1,
      MAX_IMAGE_BYTES + 1,
      MAX_IMAGE_BYTES + 1,
    ]);

    await expect(
      encodeCandidate(image(6000, 3000, 3), encoder),
    ).resolves.toBeNull();
  });

  it("asks for a 400 px cover thumbnail and crops the centre", () => {
    expect(THUMBNAIL_SIZE).toBe(400);
    expect(coverCrop(1000, 500, THUMBNAIL_SIZE)).toEqual({
      sx: 250,
      sy: 0,
      width: 500,
      height: 500,
    });
    expect(coverCrop(500, 1000, THUMBNAIL_SIZE)).toEqual({
      sx: 0,
      sy: 250,
      width: 500,
      height: 500,
    });
  });

  it("encodes the original and a WebP review thumbnail", async () => {
    const thumbnails: number[] = [];
    const encoder: CandidateEncoder = {
      encode: (_image, _size, choice) =>
        Promise.resolve(blobOf(32, choice.type)),
      thumbnail: (_image, size) => {
        thumbnails.push(size);
        return Promise.resolve(blobOf(16, "image/webp"));
      },
    };

    const encoded = await encodeCandidate(image(800, 600, 5), encoder);

    expect(encoded?.contentType).toBe("image/jpeg");
    expect(encoded?.original.size).toBe(32);
    expect(encoded?.thumbnail.type).toBe("image/webp");
    expect(thumbnails).toEqual([THUMBNAIL_SIZE]);
  });
});
