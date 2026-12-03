/**
 * Positioned text → reading-order transcript.
 *
 * Pure by construction: no pdf.js, no worker, no DOM. The worker's adapter
 * only reads each page's text items and hands them here, which is what makes
 * the line, column and running-header rules testable in Node against committed
 * PDF bytes.
 *
 * Coordinates are viewport space: origin top-left, y growing downward. pdf.js
 * reports text in PDF user space (origin bottom-left, y growing up), so the
 * worker flips it before calling in. This is the space the image placement
 * boxes use too, which is what lets the linker compare a caption with a
 * candidate without a second convention.
 */

/** One positioned run of text, in viewport space. */
export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One page's text items in viewport space, with the viewport they sit in. */
export interface PdfPageText {
  page: number;
  width: number;
  height: number;
  items: PdfTextItem[];
}

/** One grouped line: the joined text and the box it occupies. */
export interface PdfTextLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A page after line grouping, ready for header stripping. */
export interface PdfPageLines {
  page: number;
  width: number;
  height: number;
  lines: PdfTextLine[];
}

/**
 * A gap at least this many points wide — or twice the preceding line's font
 * height when that is larger — is a column boundary, not a word space. 12pt of
 * Helvetica's word space is under 4pt, so tabulated prices and dimensions keep
 * their columns while ordinary phrases do not sprout pipes.
 */
const MIN_PIPE_GAP = 12;

/** A running header/footer lives in this fraction of the page's top/bottom. */
const RUNNING_BAND = 0.1;

/** Below this many pages, repeated text is more likely a caption than a header. */
const RUNNING_MIN_PAGES = 4;

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

const isTextItem = (item: PdfTextItem): boolean =>
  normalize(item.str).length > 0;

/**
 * Group one page's items into reading-order lines: sort top to bottom, gather
 * items whose top edges agree within half a line height, then sort each line
 * left to right and join it. The line's box is the union of its items, so a
 * caption's position is available to the photo linker.
 */
export const groupLines = (page: PdfPageText): PdfPageLines => {
  const items = page.items.filter(isTextItem).sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    return a.x - b.x;
  });

  const lines: { y: number; height: number; items: PdfTextItem[] }[] = [];
  for (const item of items) {
    const height = item.height > 0 ? item.height : 12;
    const line = lines[lines.length - 1];
    if (line && Math.abs(item.y - line.y) <= Math.max(2, line.height * 0.5)) {
      line.items.push(item);
      line.y = Math.min(line.y, item.y);
      line.height = Math.max(line.height, height);
      continue;
    }
    lines.push({ y: item.y, height, items: [item] });
  }

  return {
    page: page.page,
    width: page.width,
    height: page.height,
    lines: lines.map((line) => {
      const ordered = [...line.items].sort((a, b) => a.x - b.x);
      let text = normalize(ordered[0]?.str ?? "");
      for (let index = 1; index < ordered.length; index++) {
        const previous = ordered[index - 1];
        const current = ordered[index];
        if (previous === undefined || current === undefined) continue;
        const gap = current.x - (previous.x + previous.width);
        const pipeThreshold = Math.max(MIN_PIPE_GAP, previous.height * 2);
        text += (gap >= pipeThreshold ? " | " : " ") + normalize(current.str);
      }
      const left = ordered[0]?.x ?? 0;
      const right = ordered.reduce(
        (edge, item) => Math.max(edge, item.x + item.width),
        left,
      );
      return {
        text,
        x: left,
        y: line.y,
        width: Math.max(0, right - left),
        height: line.height,
      };
    }),
  };
};

/**
 * Drop running headers and footers: a line that appears verbatim in the same
 * top/bottom band on more than half the pages, once the document has at least
 * four pages. The page count floor matters — a two-page caption repeated at
 * the same height is not a running head, and stripping it would lose content.
 */
export const stripRunningHeaders = (
  pages: readonly PdfPageLines[],
): PdfPageLines[] => {
  if (pages.length < RUNNING_MIN_PAGES) {
    return [...pages];
  }

  const occurrences = new Map<string, Set<number>>();
  for (const page of pages) {
    // Viewport space grows downward, so the top band is the small y values.
    const top = page.height * RUNNING_BAND;
    const bottom = page.height * (1 - RUNNING_BAND);
    for (const line of page.lines) {
      if (line.y >= top && line.y <= bottom) continue;
      const text = normalize(line.text);
      if (text === "") continue;
      const seen = occurrences.get(text) ?? new Set<number>();
      seen.add(page.page);
      occurrences.set(text, seen);
    }
  }

  const running = new Set(
    [...occurrences.entries()]
      .filter(([, seen]) => seen.size > pages.length / 2)
      .map(([text]) => text),
  );
  if (running.size === 0) {
    return [...pages];
  }

  return pages.map((page) => ({
    ...page,
    lines: page.lines.filter((line) => !running.has(normalize(line.text))),
  }));
};

/**
 * The transcript the analysis route receives: one `--- page N ---` marker per
 * text-bearing page, then its reading-order lines. A page with no extractable
 * text emits nothing at all — a marker with no lines would only pretend the
 * model was shown something.
 */
export const buildTranscript = (pages: readonly PdfPageLines[]): string => {
  const blocks: string[] = [];
  for (const page of pages) {
    if (page.lines.length === 0) continue;
    blocks.push(`--- page ${page.page} ---`);
    for (const line of page.lines) {
      blocks.push(line.text);
    }
  }
  return blocks.join("\n");
};

/** Group, strip and render in one step — the worker's whole text pipeline. */
export const buildPdfTranscript = (pages: readonly PdfPageText[]): string =>
  buildTranscript(stripRunningHeaders(pages.map(groupLines)));

/**
 * The positions the analysis route receives: one entry per page, with each
 * grouped line's box. This is the transcript after running headers are gone —
 * the linker should not treat a repeated page header as a caption — and the
 * line count is bounded because the wire schema is.
 */
export const buildPageText = (
  pages: readonly PdfPageLines[],
  maxLines = 2_000,
): PdfPageLines[] =>
  pages.map((page) => ({
    ...page,
    lines: page.lines.slice(0, maxLines),
  }));
