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
 * callback form is the public way to wait for it. A globally cached image (the
 * same XObject painted on a later page) is kept on `commonObjs` and carries a
 * document-level id, while a page-local decode is on `page.objs`. Asking the
 * wrong store would wait forever, so the id's global prefix chooses the first
 * store; the other is tried only if the first answers nothing.
 */
const isImageObject = (value: unknown): value is RawImageData =>
  typeof value === "object" && value !== null;

const readObject = (
  store: PdfObjectStore,
  objId: string,
): Promise<RawImageData | null> =>
  new Promise((resolve) => {
    try {
      store.get(
        objId,
        (value) => resolve(isImageObject(value) ? value : null),
        () => resolve(null),
      );
    } catch {
      resolve(null);
    }
  });

const imageObject = async (
  page: PdfPageLike,
  objId: string,
): Promise<RawImageData | null> => {
  const globallyCached = objId.startsWith("g_");
  const first = globallyCached ? page.commonObjs : page.objs;
  const second = globallyCached ? page.objs : page.commonObjs;
  return (await readObject(first, objId)) ?? (await readObject(second, objId));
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
    // The cap's losers are not encoded; dropping the map releases their pixels
    // before the encoding pass holds the kept ones.
    state.byHash.clear();

    const mint = options.mint ?? mintId;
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
      droppedCandidateCount: dropped,
      scannedPages: [...state.scannedPages].sort((left, right) => left - right),
    };
  } finally {
    await task.destroy();
  }
};
