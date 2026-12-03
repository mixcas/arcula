/**
 * The pdf.js document read: text and painted images in one page loop.
 *
 * The worker dynamically imports `pdfjs-dist` and hands the module here. This
 * module owns the loop, and nothing else in the app imports the parser: the
 * page-side client only starts the worker, and the test passes the same module
 * in from Node. Everything downstream — line grouping, candidate decisions,
 * encoding — is a pure function on the data this loop produces.
 *
 * One document is opened for the whole read, and each page is cleaned up as
 * soon as its text, images and pixels have been taken. Candidate pixels for
 * distinct images are kept until the document ends because dedupe and the
 * 300-cap ranking need the whole set; the encoded originals are what the
 * worker posts back, never the source PDF.
 */

import { mintId, type PdfCandidate } from "@arcula/shared";
import {
  capCandidates,
  collectPage,
  createCollectState,
  encodeCandidate,
  rankCandidates,
  type CandidateEncoder,
  type PaintedImage,
  type PixelDigest,
} from "./candidates";
import {
  decodePaintedImage,
  paintedImageOps,
  type BitmapToPixels,
  type OperatorConstants,
  type PaintingOperatorList,
  type PlacementViewport,
  type RawImageData,
} from "./pdfPainting";
import {
  pdfDocumentOptions,
  type PdfDocumentOptions,
} from "./pdfDocumentOptions";
import { pdfPageLimitRefused } from "./pdfLimits";
import { isNonTextPage } from "./pageKind";
import {
  scanRenderSize,
  type PdfScanUpload,
  type ScanPageRenderer,
} from "./scanRender";
import {
  buildPageText,
  buildTranscript,
  groupLines,
  stripRunningHeaders,
  type PdfPageLines,
  type PdfPageText,
  type PdfTextItem,
} from "./transcript";

/** The part of pdf.js's module this read uses. */
export interface PdfJsLike {
  OPS: OperatorConstants;
  getDocument(options: PdfDocumentOptions): {
    promise: Promise<PdfDocumentLike>;
    destroy(): Promise<void>;
  };
}

interface PdfDocumentLike {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageLike>;
  cleanup?(): Promise<void>;
}

interface PdfObjectStore {
  get(
    objId: string,
    callback?: (value: unknown) => void,
    errorCallback?: (error: unknown) => void,
  ): unknown;
}

interface PdfPageLike {
  getViewport(parameters: { scale: number }): PlacementViewport;
  getTextContent(): Promise<{ items: unknown[] }>;
  getOperatorList(): Promise<PaintingOperatorList>;
  objs: PdfObjectStore;
  commonObjs: PdfObjectStore;
  cleanup(): void;
}

/** One candidate's bytes and metadata, ready to presign and upload. */
export interface PdfCandidateUpload {
  candidate: PdfCandidate;
  original: Blob;
  thumbnail: Blob;
}

export interface PdfPageProgress {
  page: number;
  pageCount: number;
  /** Distinct candidates found so far, across every page read. */
  candidates: number;
}

export interface ReadPdfOptions {
  /** The canvas implementation; the worker passes the browser's. */
  encoder: CandidateEncoder;
  /**
   * Paint one textless page to a JPEG. The worker supplies the browser
   * adapter; a Node test supplies a fake that only records the size.
   */
  renderScan?: ScanPageRenderer;
  digest?: PixelDigest;
  /** The fallback for a browser that still produced an `ImageBitmap`. */
  bitmapToPixels?: BitmapToPixels;
  mint?: () => string;
  onPage?: (progress: PdfPageProgress) => void;
}

/** The read completed, or the page ceiling refused the file. */
export type ReadPdfOutcome =
  | {
      kind: "done";
      pageCount: number;
      transcript: string;
      pageText: PdfPageLines[];
      candidates: PdfCandidate[];
      uploads: PdfCandidateUpload[];
      /** Each textless page's rendered original, staged like a candidate. */
      scans: PdfScanUpload[];
      droppedCandidateCount: number;
      scannedPages: number[];
    }
  | { kind: "too-many-pages"; pageCount: number };

interface RawTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

const toTextItem = (
  raw: RawTextItem,
  viewport: PlacementViewport,
): PdfTextItem | null => {
  if (typeof raw.str !== "string" || raw.str.trim() === "") return null;
  const transform = Array.isArray(raw.transform) ? raw.transform : null;
  if (
    transform === null ||
    !Number.isFinite(transform[4]) ||
    !Number.isFinite(transform[5])
  ) {
    return null;
  }
  const height = typeof raw.height === "number" ? raw.height : 0;
  // pdf.js's y is the baseline in bottom-left user space; the transcript's y
  // is the top of the line in a top-left viewport.
  const point = viewport.convertToViewportPoint(
    Number(transform[4]),
    Number(transform[5]),
  );
  return {
    str: raw.str,
    x: point[0] ?? 0,
    y: (point[1] ?? 0) - height,
    width: typeof raw.width === "number" ? raw.width : 0,
    height,
  };
};

const textItemsOf = (page: PdfPageLike): Promise<unknown[]> =>
  page.getTextContent().then((content) => content.items);

/**
 * Resolve a painted XObject once pdf.js has decoded it.
 *
 * `getOperatorList` returns before image data is ready; the object store's
 * callback form is the public way to wait for it. A page-local decode lands on
 * `page.objs` and a globally cached one (the same XObject painted on a later
 * page) on `commonObjs`, and which one an id uses is pdf.js's choice, not a
 * documented shape — so both are asked and the first answer wins. A timeout
 * makes an object pdf.js never resolves a missing image, not a stuck import.
 */
const isImageObject = (value: unknown): value is RawImageData =>
  typeof value === "object" && value !== null;

/** Generous enough for a very large decode, short enough not to hang a read. */
const OBJECT_TIMEOUT_MS = 15_000;

const readObject = (
  store: PdfObjectStore,
  objId: string,
): Promise<RawImageData | null> =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (value: RawImageData | null): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      store.get(
        objId,
        (value) => finish(isImageObject(value) ? value : null),
        () => finish(null),
      );
    } catch {
      finish(null);
    }
  });

const imageObject = async (
  page: PdfPageLike,
  objId: string,
): Promise<RawImageData | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), OBJECT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      readObject(page.objs, objId),
      readObject(page.commonObjs, objId),
      timeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * Read every page: positioned text, painted images, candidate decisions, then
 * encode the candidates the cap kept.
 */
export const readPdfDocument = async (
  pdfjs: PdfJsLike,
  bytes: ArrayBuffer,
  options: ReadPdfOptions,
): Promise<ReadPdfOutcome> => {
  const task = pdfjs.getDocument(pdfDocumentOptions(bytes));
  const document = await task.promise;
  try {
    if (pdfPageLimitRefused(document.numPages)) {
      return { kind: "too-many-pages", pageCount: document.numPages };
    }

    const textPages: PdfPageText[] = [];
    const state = createCollectState();
    const mint = options.mint ?? mintId;
    const scans: PdfScanUpload[] = [];

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });

      const items: PdfTextItem[] = [];
      for (const raw of await textItemsOf(page)) {
        const item = toTextItem(raw as RawTextItem, viewport);
        if (item) items.push(item);
      }
      const textPage: PdfPageText = {
        page: pageNumber,
        width: viewport.width,
        height: viewport.height,
        items,
      };
      textPages.push(textPage);

      const painted: PaintedImage[] = [];
      const operators = await page.getOperatorList();
      const raws = await paintedImageOps(
        operators,
        viewport,
        pdfjs.OPS,
        (objId) => imageObject(page, objId),
      );
      for (const rawImage of raws) {
        const image = await decodePaintedImage(
          rawImage.raw,
          options.bitmapToPixels,
        );
        if (image !== null) painted.push({ image, bounds: rawImage.bounds });
      }

      const grouped = groupLines(textPage);
      const hasText = !isNonTextPage(
        grouped.lines.map((line) => line.text).join("\n"),
      );

      // A textless page is a picture of a page. Render it while pdf.js still
      // holds it, at most 1600 px on the long edge, so the worker can read its
      // metadata and Review can offer the whole page by hand. The render is a
      // scan, never a candidate: it gets its own entry id and its own list.
      if (!hasText && options.renderScan !== undefined) {
        const size = scanRenderSize(viewport.width, viewport.height);
        try {
          const original = await options.renderScan(page, size);
          scans.push({
            entryId: mint(),
            page: pageNumber,
            width: size.width,
            height: size.height,
            original,
          });
        } catch {
          // One unrenderable page must not sink the document; the pages that
          // did render still reach analysis and the scan list stays honest.
        }
      }

      await collectPage(
        state,
        {
          page: pageNumber,
          width: viewport.width,
          height: viewport.height,
          hasText,
          images: painted,
        },
        options.digest,
      );

      page.cleanup();
      // The document-level image and font caches are what accumulate across
      // pages (research measured ~31 MB per page with one proxy); clearing
      // them after each page keeps a long import flat at roughly one page.
      await document.cleanup?.();
      options.onPage?.({
        page: pageNumber,
        pageCount: document.numPages,
        candidates: state.byHash.size,
      });
    }

    const stripped = stripRunningHeaders(textPages.map(groupLines));
    const ranked = rankCandidates([...state.byHash.values()]);
    const { kept, droppedCandidateCount } = capCandidates(ranked);
    // The cap's losers are not encoded; dropping the ranked list and the map
    // releases their pixels before the encoding pass holds the kept ones.
    ranked.length = 0;
    state.byHash.clear();

    const candidates: PdfCandidate[] = [];
    const uploads: PdfCandidateUpload[] = [];
    // An encode no size could bring under the byte cap — or a canvas that
    // failed — is one more candidate left out; Review's count says how many,
    // whatever the reason.
    let dropped = droppedCandidateCount;

    for (const [index, keptCandidate] of kept.entries()) {
      let encoded: Awaited<ReturnType<typeof encodeCandidate>>;
      try {
        encoded = await encodeCandidate(keptCandidate.image, options.encoder);
      } catch {
        encoded = null;
      }
      if (encoded === null) {
        dropped += 1;
        continue;
      }
      const candidate: PdfCandidate = {
        entryId: mint(),
        name: `Photo ${index + 1}`,
        page: keptCandidate.page,
        pages: keptCandidate.pages,
        bounds: keptCandidate.bounds,
        width: keptCandidate.width,
        height: keptCandidate.height,
        fullPage: keptCandidate.fullPage,
      };
      candidates.push(candidate);
      uploads.push({
        candidate,
        original: encoded.original,
        thumbnail: encoded.thumbnail,
      });
    }

    return {
      kind: "done",
      pageCount: document.numPages,
      transcript: buildTranscript(stripped),
      pageText: buildPageText(stripped),
      candidates,
      uploads,
      scans,
      droppedCandidateCount: dropped,
      scannedPages: [...state.scannedPages].sort((left, right) => left - right),
    };
  } finally {
    await task.destroy();
  }
};
