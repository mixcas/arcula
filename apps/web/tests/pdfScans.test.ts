import { describe, expect, it, vi } from "vitest";
import type { CandidateEncoder } from "@/components/manage/import/pdf/candidates";
import { isNonTextPage } from "@/components/manage/import/pdf/pageKind";
import {
  readPdfDocument,
  type PdfJsLike,
} from "@/components/manage/import/pdf/pdfPages";
import {
  SCAN_ENCODING,
  SCAN_LONG_EDGE_PX,
  scanRenderSize,
} from "@/components/manage/import/pdf/scanRender";

/**
 * Scanned pages are classified, rendered and staged apart from candidates.
 *
 * The threshold and the render size are our decisions, and the page loop is
 * where a textless page becomes a render instead of a candidate. pdf.js and
 * the canvas are both fakes: the adapter only has to hand each textless page
 * to the renderer with the right size and keep its entry id out of the
 * candidate set.
 */

const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  paintImageXObject: 4,
  paintInlineImageXObject: 5,
  paintFormXObjectBegin: 6,
  paintFormXObjectEnd: 7,
};

interface FakePage {
  items: unknown[];
  images: { objId: string; width: number }[];
}

const viewportFor = (width: number, height: number, scale: number) => ({
  width: width * scale,
  height: height * scale,
  convertToViewportPoint: (x: number, y: number): [number, number] => [
    x * scale,
    y * scale,
  ],
});

const fakePage = (page: FakePage) => ({
  getViewport: ({ scale }: { scale: number }) => viewportFor(612, 792, scale),
  getTextContent: () => Promise.resolve({ items: page.items }),
  getOperatorList: () =>
    Promise.resolve({
      fnArray: page.images.flatMap(() => [
        OPS.save,
        OPS.transform,
        OPS.paintImageXObject,
        OPS.restore,
      ]),
      argsArray: page.images.flatMap((image) => [
        [],
        [1, 0, 0, 1, 0, 0],
        [image.objId],
        [],
      ]),
    }),
  objs: {
    get: (objId: string, callback?: (value: unknown) => void) => {
      const image = page.images.find((entry) => entry.objId === objId);
      if (image === undefined) return undefined;
      const value = {
        width: image.width,
        height: image.width,
        kind: 3,
        data: new Uint8Array(image.width * image.width * 4),
      };
      callback?.(value);
      return value;
    },
  },
  commonObjs: { get: () => undefined },
  cleanup: () => undefined,
});

const textItem = (text: string, y = 700) => ({
  str: text,
  transform: [1, 0, 0, 1, 72, y],
  width: text.length * 6,
  height: 12,
});

const fakePdfjs = (pages: FakePage[]): PdfJsLike => ({
  OPS,
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: pages.length,
      getPage: (pageNumber: number) =>
        Promise.resolve(fakePage(pages[pageNumber - 1])),
      cleanup: () => Promise.resolve(),
    }),
    destroy: () => Promise.resolve(),
  }),
});

const encoder: CandidateEncoder = {
  encode: (_image, _size, choice) =>
    Promise.resolve(new Blob([new Uint8Array(8)], { type: choice.type })),
  thumbnail: () =>
    Promise.resolve(new Blob([new Uint8Array(4)], { type: "image/webp" })),
};

const read = async (pages: FakePage[], provided?: ReturnType<typeof vi.fn>) => {
  let minted = 0;
  const scan =
    provided ??
    vi.fn(() =>
      Promise.resolve(new Blob([new Uint8Array(16)], { type: "image/jpeg" })),
    );
  const outcome = await readPdfDocument(fakePdfjs(pages), new ArrayBuffer(8), {
    encoder,
    mint: () => `id${++minted}`,
    renderScan: scan,
  });
  if (outcome.kind !== "done") throw new Error("expected a completed read");
  return { outcome, renderScan: scan };
};

describe("the scanned-page threshold", () => {
  it("treats a page below 20 non-whitespace characters as a scan", () => {
    expect(isNonTextPage("Nineteen char text")).toBe(true);
    expect(isNonTextPage("Nineteen characters!!")).toBe(false);
    // Whitespace never counts toward the floor.
    expect(isNonTextPage("          \n\n\t   ")).toBe(true);
    expect(isNonTextPage("A real caption line here")).toBe(false);
  });
});

describe("the scan render size", () => {
  it("fits a page's long edge to 1600 px without changing its shape", () => {
    expect(scanRenderSize(612, 792)).toEqual({
      width: 1236,
      height: 1600,
      scale: 1600 / 792,
    });
    expect(scanRenderSize(1200, 800)).toEqual({
      width: 1600,
      height: 1067,
      scale: 1600 / 1200,
    });
  });

  it("encodes every scan as JPEG at quality 0.82", () => {
    expect(SCAN_LONG_EDGE_PX).toBe(1600);
    expect(SCAN_ENCODING).toEqual({ type: "image/jpeg", quality: 0.82 });
  });
});

describe("the page loop's scan render", () => {
  it("renders a textless page and leaves it out of the candidates", async () => {
    const { outcome } = await read([
      { items: [textItem("Study in Red, 1985, oil on canvas")], images: [] },
      {
        items: [],
        images: [{ objId: "plate", width: 200 }],
      },
    ]);

    expect(outcome.scannedPages).toEqual([2]);
    expect(outcome.scans).toHaveLength(1);
    expect(outcome.scans[0]).toMatchObject({
      entryId: "id1",
      page: 2,
      width: 1236,
      height: 1600,
    });
    expect(outcome.scans[0]?.original.type).toBe("image/jpeg");
    // The page's own partial image is still a candidate, but the page render
    // is never one: the two populations have disjoint entry ids.
    expect(outcome.candidates.map((candidate) => candidate.entryId)).toEqual([
      "id2",
    ]);
    expect(
      outcome.candidates.some(
        (candidate) => candidate.entryId === outcome.scans[0]?.entryId,
      ),
    ).toBe(false);
  });

  it("asks for the page's own size and never renders a text page", async () => {
    const { outcome, renderScan } = await read([
      { items: [textItem("A caption long enough to be text")], images: [] },
      { items: [textItem("x")], images: [] },
    ]);

    expect(outcome.scannedPages).toEqual([2]);
    expect(renderScan).toHaveBeenCalledTimes(1);
    expect(renderScan.mock.calls[0]?.[1]).toEqual({
      width: 1236,
      height: 1600,
      scale: 1600 / 792,
    });
  });

  it("keeps a page out of the scan list when its render fails", async () => {
    const { outcome } = await read(
      [
        { items: [], images: [] },
        { items: [textItem("Study in Red, 1985, oil on canvas")], images: [] },
      ],
      vi.fn(() => Promise.reject(new Error("canvas refused"))),
    );

    expect(outcome.scans).toEqual([]);
    expect(outcome.scannedPages).toEqual([1]);
    expect(outcome.candidates).toEqual([]);
  });
});
