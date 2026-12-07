/**
 * The PDF's derived geometry, as pure data.
 *
 * The document has no measured Letter template underneath it: everything the
 * renderer draws is computed here from the page size and the metadata the
 * resolved field set needs. This module owns the margins, the two-column
 * metadata block, the deterministic line wrapping, the photo area that is
 * whatever the metadata leaves, the metadata pagination and the grid capacity.
 *
 * The renderer draws exactly what this module answers — one `Text` per computed
 * line, at the computed position — so it never has to guess how react-pdf would
 * wrap. Pure by construction: no React, no react-pdf, no DOM.
 */

import {
  type Artwork,
  type ArtworkFieldKey,
  type PdfCrop,
  type PdfPageSize,
} from "@arcula/shared";

import { ARTWORK_AVAILABILITY_LABELS } from "../../catalogueSurface";

/** The page's side margin: 0.75 in, the one constant the design kept. */
const PDF_MARGIN = 54;

/** The body size and the line rhythm both pages print at. */
const PDF_BODY_SIZE = 12;
const PDF_TITLE_SIZE = 12;
const PDF_LINE_HEIGHT = 16.27;

/** The one-line header above every page. */
const PDF_HEADER_SIZE = 10;
const PDF_HEADER_BASELINE = 45.38;

/** The gutter between the two metadata columns. */
export const PDF_COLUMN_GAP = 36;

/** Metadata always reflows into two columns. */
const PDF_METADATA_COLUMNS = 2;

/** Where the photo box begins, just under the header. */
const PDF_PHOTO_TOP = 60;

/** The breathing space between the photo box and the metadata block. */
const PDF_METADATA_GAP = 18;

/**
 * The smallest photo area a page keeps before the metadata continues instead.
 * A page whose image has shrunk below this is no longer a photo page.
 */
export const PDF_PHOTO_FLOOR = 180;

/** Where a grid page's first row begins, under the header. */
const PDF_GRID_TOP = 80;

/** The vertical gap between two grid rows. */
const PDF_GRID_ROW_GAP = 24;

/** Two grid columns, as the design has always had. */
const PDF_GRID_COLUMNS = 2;

/** Six works per grid page: two columns by three rows. */
export const PDF_GRID_MAX_WORKS = 6;

/**
 * The average advance of one body glyph, as a fraction of the type size.
 *
 * Wrapping is estimated rather than measured: the renderer's font metrics are
 * not available to a pure resolver, and a deterministic estimate is what makes
 * the drawn rows match the computed ones. 0.52 em is a conservative average for
 * the dark grotesque at body size; a line it accepts prints no wider than its
 * column in practice.
 */
const PDF_AVERAGE_GLYPH_WIDTH = 0.52;

/** Title and Artist Name lead every metadata block and are never togglable. */
export const PDF_LEADING_FIELDS = ["title", "artistName"] as const;

export type PdfLeadingField = (typeof PDF_LEADING_FIELDS)[number];

/** Every row a metadata block can print: the two fixed ones, then the registry. */
export type PdfMetadataFieldKey = PdfLeadingField | ArtworkFieldKey;

/** One field as the document prints it: a bare value, never a label. */
export interface PdfMetadataField {
  readonly key: PdfMetadataFieldKey;
  readonly value: string;
}

/** The page's point geometry, derived from the portrait page size. */
export interface PdfPageMetrics {
  readonly pageSize: PdfPageSize;
  readonly width: number;
  readonly height: number;
  readonly margin: number;
  /** width − 2 × margin. */
  readonly contentWidth: number;
  /** One metadata column's width: (contentWidth − gutter) / 2. */
  readonly columnWidth: number;
  /** The last printable y: height − margin. */
  readonly bottom: number;
  readonly headerSize: number;
  readonly headerBaseline: number;
  readonly bodySize: number;
  readonly titleSize: number;
  readonly lineHeight: number;
  readonly photoTop: number;
  readonly photoFloor: number;
  readonly metadataGap: number;
  readonly gridTop: number;
  readonly gridRowGap: number;
  readonly gridColumns: number;
}

/**
 * The two portrait sizes the settings can name. A4 is 210 × 297 mm in points;
 * both are portrait and neither is landscape (out of scope for v1).
 */
const PAGE_DIMENSIONS: Readonly<
  Record<PdfPageSize, { width: number; height: number }>
> = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
};

export function pdfPageMetrics(pageSize: PdfPageSize): PdfPageMetrics {
  const { width, height } = PAGE_DIMENSIONS[pageSize];
  const contentWidth = width - PDF_MARGIN * 2;
  return {
    pageSize,
    width,
    height,
    margin: PDF_MARGIN,
    contentWidth,
    columnWidth: (contentWidth - PDF_COLUMN_GAP) / 2,
    bottom: height - PDF_MARGIN,
    headerSize: PDF_HEADER_SIZE,
    headerBaseline: PDF_HEADER_BASELINE,
    bodySize: PDF_BODY_SIZE,
    titleSize: PDF_TITLE_SIZE,
    lineHeight: PDF_LINE_HEIGHT,
    photoTop: PDF_PHOTO_TOP,
    photoFloor: PDF_PHOTO_FLOOR,
    metadataGap: PDF_METADATA_GAP,
    gridTop: PDF_GRID_TOP,
    gridRowGap: PDF_GRID_ROW_GAP,
    gridColumns: PDF_GRID_COLUMNS,
  };
}

/** The recorded value of one row, trimmed, or null when there is nothing to print. */
function metadataValue(
  artwork: Artwork,
  key: PdfMetadataFieldKey,
): string | null {
  if (key === "title") {
    return artwork.title.trim() || null;
  }
  if (key === "artistName") {
    return artwork.artistName.trim() || null;
  }
  if (key === "availability") {
    return artwork.availability
      ? ARTWORK_AVAILABILITY_LABELS[artwork.availability]
      : null;
  }
  return artwork[key]?.trim() || null;
}

/**
 * The rows one work prints, in the resolved order, values bare.
 *
 * Money is the recorded string, never reformatted: the document shows the
 * number the Catalogue holds. Availability is the one enum, so it prints its
 * recorded state's word rather than its slug. An absent, null or blank value
 * leaves no row and no gap.
 */
export function artworkMetadata(
  artwork: Artwork,
  rows: readonly PdfMetadataFieldKey[],
): PdfMetadataField[] {
  const fields: PdfMetadataField[] = [];
  for (const key of rows) {
    const value = metadataValue(artwork, key);
    if (value) {
      fields.push({ key, value });
    }
  }
  return fields;
}

/** One laid-out line: the text and whether it is the emphasised Title. */
export interface PdfMetadataLine {
  readonly text: string;
  readonly emphasis: "title" | "body";
}

/**
 * One line's estimated width in points: the wrapper's only measurement, so a
 * line it accepts is a line the column holds.
 */
const measurePdfText = (text: string, size: number): number =>
  text.length * size * PDF_AVERAGE_GLYPH_WIDTH;

/**
 * Break a value into printed lines at a column width.
 *
 * Greedy on word boundaries; a word longer than the column is broken by
 * character so it can never overflow. The answer is deterministic and complete:
 * joining the lines with a space is the trimmed input.
 */
export function wrapPdfText(
  text: string,
  width: number,
  metrics: PdfPageMetrics,
  size: number = metrics.bodySize,
): string[] {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) {
    return [];
  }

  const lines: string[] = [];
  let line = "";
  const fits = (candidate: string): boolean =>
    measurePdfText(candidate, size) <= width;

  for (const word of words) {
    const candidate = line === "" ? word : `${line} ${word}`;
    if (fits(candidate)) {
      line = candidate;
      continue;
    }
    if (line !== "") {
      lines.push(line);
      line = "";
    }
    if (fits(word)) {
      line = word;
      continue;
    }
    // A token wider than the column: break it so it cannot overflow.
    for (const character of word) {
      const grown = `${line}${character}`;
      if (line !== "" && !fits(grown)) {
        lines.push(line);
        line = character;
      } else {
        line = grown;
      }
    }
  }

  if (line !== "") {
    lines.push(line);
  }
  return lines;
}

/**
 * Every printed line of one work, in registry order.
 *
 * The Title's lines are emphasised; every other row is body copy. The width is
 * the column the caller will draw into, so a grid cell and a photo page can ask
 * for the same order at different widths.
 */
export function metadataLines(
  fields: readonly PdfMetadataField[],
  metrics: PdfPageMetrics,
  width: number,
): PdfMetadataLine[] {
  const lines: PdfMetadataLine[] = [];
  for (const field of fields) {
    const emphasis = field.key === "title" ? "title" : "body";
    const size = emphasis === "title" ? metrics.titleSize : metrics.bodySize;
    for (const text of wrapPdfText(field.value, width, metrics, size)) {
      lines.push({ text, emphasis });
    }
  }
  return lines;
}

/** A block's two columns, and the height the taller one needs. */
export interface PdfMetadataBlock {
  readonly columns: readonly [
    readonly PdfMetadataLine[],
    readonly PdfMetadataLine[],
  ];
  readonly lineCount: number;
  readonly height: number;
}

/**
 * Flow the lines into two columns, reading down the left then down the right.
 *
 * The split is by line count so the columns end together, with Title and Artist
 * Name always leading the left column: a two-row record puts both there rather
 * than splitting the document's only identity across two columns.
 */
export function metadataBlock(
  lines: readonly PdfMetadataLine[],
  metrics: PdfPageMetrics,
): PdfMetadataBlock {
  const split =
    lines.length <= PDF_LEADING_FIELDS.length
      ? lines.length
      : Math.max(
          PDF_LEADING_FIELDS.length,
          Math.ceil(lines.length / PDF_METADATA_COLUMNS),
        );
  const left = lines.slice(0, split);
  const right = lines.slice(split);
  const lineCount = Math.max(left.length, right.length);
  return {
    columns: [left, right],
    lineCount,
    height: lineCount * metrics.lineHeight,
  };
}

/**
 * How many metadata lines the first page of a photo work holds above the photo
 * floor. Everything beyond continues on following pages rather than clipping.
 */
export function photoMetadataLineCapacity(metrics: PdfPageMetrics): number {
  const top = metrics.photoTop + metrics.photoFloor + metrics.metadataGap;
  return Math.max(1, Math.floor((metrics.bottom - top) / metrics.lineHeight));
}

/** How many metadata lines a continuation page holds: the photo's area too. */
export function continuationMetadataLineCapacity(
  metrics: PdfPageMetrics,
): number {
  return Math.max(
    1,
    Math.floor((metrics.bottom - metrics.photoTop) / metrics.lineHeight),
  );
}

/**
 * Split the lines into pages: the first capacity, then the continuation's for
 * every page after it. A record longer than several pages keeps every line.
 */
export function paginateMetadataLines(
  lines: readonly PdfMetadataLine[],
  capacities: readonly number[],
): PdfMetadataLine[][] {
  if (lines.length === 0) {
    return [];
  }
  const chunks: PdfMetadataLine[][] = [];
  let index = 0;
  while (index < lines.length) {
    const capacity = Math.max(
      1,
      capacities[Math.min(chunks.length, capacities.length - 1)] ?? 1,
    );
    chunks.push(lines.slice(index, index + capacity));
    index += capacity;
  }
  return chunks;
}

/** A rectangle in points, measured from the page's top-left. */
export interface PdfBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A size in points, as a converted photo reports its own print size. */
export interface PdfSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Place a photo of a known print size in a box: `contain` or `cover`.
 *
 * Both keep the photo's proportions and centre it in the box.
 *
 * - `contain` scales down until the whole photo fits, never up: a source
 *   smaller than the box keeps its own size, which is also the cap that stops a
 *   box-fitted conversion from printing a hair taller than the box.
 * - `cover` scales up until the photo fills the box, so the overflowing axis
 *   extends past the box and the renderer clips it.
 *
 * The answer is in page coordinates. A cover placement can therefore sit left
 * of or above the box; the document clips it to the box's rectangle.
 */
export function placeInBox(
  printed: PdfSize,
  box: PdfBox,
  crop: PdfCrop = "contain",
): PdfBox {
  const sourceWidth = Math.max(0, printed.width);
  const sourceHeight = Math.max(0, printed.height);
  if (sourceWidth === 0 || sourceHeight === 0) {
    return { left: box.left, top: box.top, width: 0, height: 0 };
  }

  const scale =
    crop === "cover"
      ? Math.max(box.width / sourceWidth, box.height / sourceHeight)
      : Math.min(1, box.width / sourceWidth, box.height / sourceHeight);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * The photo area above a metadata block that starts at `metadataTop`.
 *
 * This is the whole remaining free rectangle, so a `contain` photo keeps its
 * own proportions and the box's aspect crops nothing. The metadata pagination
 * guarantees the block is short enough to leave at least the floor.
 */
export function imageBoxAbove(
  metrics: PdfPageMetrics,
  metadataTop: number,
): PdfBox {
  return {
    left: metrics.margin,
    top: metrics.photoTop,
    width: metrics.contentWidth,
    height: metadataTop - metrics.metadataGap - metrics.photoTop,
  };
}

/**
 * How many works one grid page holds, from the tallest cell the field set
 * needs.
 *
 * Two columns, packed in rows; the answer never exceeds the design's six and
 * never falls below one, so a verbose record gets a page of its own rather than
 * an overflowing cell.
 */
export function pdfGridCapacity(
  metrics: PdfPageMetrics,
  cellHeight: number,
): number {
  const available = metrics.bottom - metrics.gridTop;
  if (cellHeight <= 0) {
    return PDF_GRID_MAX_WORKS;
  }
  const rows = Math.floor(
    (available + metrics.gridRowGap) / (cellHeight + metrics.gridRowGap),
  );
  if (rows < 1) {
    return 1;
  }
  return Math.min(PDF_GRID_MAX_WORKS, rows * metrics.gridColumns);
}
