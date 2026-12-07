/**
 * The rendered page list, as pure data.
 *
 * The page plan decides membership and order; this module turns each planned
 * page into what the renderer draws: the photo's box, the two metadata columns,
 * the extra pages a long record needs, and the grid's cell positions. The
 * document then draws exactly these lines at exactly these coordinates, so it
 * never re-decides a wrap or a split.
 *
 * Pure by construction: no React, no react-pdf, no DOM.
 */

import type { Artwork, ArtworkPhoto } from "@arcula/shared";

import type { CataloguePdfPage } from "./cataloguePdfPlan";
import type { PrintedArtworkFields } from "./cataloguePdfPreflight";
import {
  artworkMetadata,
  continuationMetadataLineCapacity,
  imageBoxAbove,
  metadataBlock,
  metadataLines,
  paginateMetadataLines,
  pdfGridCapacity,
  photoMetadataLineCapacity,
  PDF_COLUMN_GAP,
  type PdfBox,
  type PdfMetadataBlock,
  type PdfMetadataLine,
  type PdfPageMetrics,
} from "./pdfGeometry";

/** One photo page: the image area the metadata left, and the metadata itself. */
export interface PdfPhotoPage {
  readonly kind: "photo";
  readonly artwork: Artwork;
  readonly photo: ArtworkPhoto;
  readonly imageBox: PdfBox;
  /** The first metadata line's box top. */
  readonly metadataTop: number;
  readonly metadata: PdfMetadataBlock;
}

/**
 * A continuation page: the rest of a metadata block that could not fit above
 * the photo floor. It keeps the same work's header and draws no second photo.
 */
export interface PdfMetadataPage {
  readonly kind: "metadata";
  readonly artwork: Artwork;
  readonly metadataTop: number;
  readonly metadata: PdfMetadataBlock;
}

/** One work's place on a grid page: a single column of computed lines. */
export interface PdfGridCell {
  readonly artwork: Artwork;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly lines: readonly PdfMetadataLine[];
}

/** A no-photo page: up to the resolved number of works, in one or two columns. */
export interface PdfGridPage {
  readonly kind: "grid";
  readonly artworks: Artwork[];
  readonly columns: 1 | 2;
  readonly cells: readonly PdfGridCell[];
}

export interface PdfEmptyPage {
  readonly kind: "empty";
}

export type PdfPageLayout =
  PdfPhotoPage | PdfMetadataPage | PdfGridPage | PdfEmptyPage;

/**
 * The grid capacity one field set needs: the tallest cell at a grid column's
 * width decides, so no work on a page can overflow its cell.
 */
export function gridCapacityFor(
  metrics: PdfPageMetrics,
  works: readonly Artwork[],
  fields: PrintedArtworkFields,
): number {
  let tallest = 0;
  for (const artwork of works) {
    const lines = metadataLines(
      artworkMetadata(artwork, fields.rows),
      metrics,
      metrics.columnWidth,
    );
    tallest = Math.max(tallest, lines.length * metrics.lineHeight);
  }
  return pdfGridCapacity(metrics, tallest);
}

/**
 * One photo work's pages: the photo page, then one metadata page per overflow.
 *
 * The metadata is anchored to the bottom margin and the photo takes the space
 * above it. That is the shrink the design asks for: a verbose field set makes
 * the image smaller, and only when the block would push the image under its
 * floor does the block continue on a following page instead of clipping.
 */
function layoutPhotoPages(
  artwork: Artwork,
  photo: ArtworkPhoto,
  fields: PrintedArtworkFields,
  metrics: PdfPageMetrics,
): PdfPageLayout[] {
  const lines = metadataLines(
    artworkMetadata(artwork, fields.rows),
    metrics,
    metrics.columnWidth,
  );
  const chunks = paginateMetadataLines(lines, [
    photoMetadataLineCapacity(metrics),
    continuationMetadataLineCapacity(metrics),
  ]);
  // A record with nothing printable still keeps its photo page: the plan, not
  // the metadata, decided the work is in the document.
  const pageChunks = chunks.length > 0 ? chunks : [[]];

  return pageChunks.map((chunk, index) => {
    const metadata = metadataBlock(chunk, metrics);
    if (index === 0) {
      const metadataTop = metrics.bottom - metadata.height;
      return {
        kind: "photo",
        artwork,
        photo,
        imageBox: imageBoxAbove(metrics, metadataTop),
        metadataTop,
        metadata,
      };
    }
    return {
      kind: "metadata",
      artwork,
      metadataTop: metrics.photoTop,
      metadata,
    };
  });
}

/** One grid page's cells, packed in rows that clear the tallest cell of each. */
function layoutGridPage(
  artworks: Artwork[],
  fields: PrintedArtworkFields,
  metrics: PdfPageMetrics,
  capacity: number,
): PdfGridPage {
  const columns: 1 | 2 = capacity === 1 ? 1 : 2;
  const width = columns === 1 ? metrics.contentWidth : metrics.columnWidth;
  const columnStep = metrics.columnWidth + PDF_COLUMN_GAP;

  const cells = artworks.map((artwork, index) => ({
    artwork,
    column: index % columns,
    row: Math.floor(index / columns),
    lines: metadataLines(artworkMetadata(artwork, fields.rows), metrics, width),
  }));

  const rowHeights = new Map<number, number>();
  for (const cell of cells) {
    const height = cell.lines.length * metrics.lineHeight;
    rowHeights.set(cell.row, Math.max(rowHeights.get(cell.row) ?? 0, height));
  }

  let top = metrics.gridTop;
  const rowTops = new Map<number, number>();
  const rows = Math.max(0, ...cells.map((cell) => cell.row));
  for (let row = 0; row <= rows; row += 1) {
    rowTops.set(row, top);
    top += (rowHeights.get(row) ?? 0) + metrics.gridRowGap;
  }

  return {
    kind: "grid",
    artworks,
    columns,
    cells: cells.map((cell) => ({
      artwork: cell.artwork,
      left: metrics.margin + cell.column * columnStep,
      top: rowTops.get(cell.row) ?? metrics.gridTop,
      width,
      lines: cell.lines,
    })),
  };
}

/** Turn the plan's membership pages into the pages the document draws. */
export function layoutPdfPages(
  plan: readonly CataloguePdfPage[],
  fields: PrintedArtworkFields,
  metrics: PdfPageMetrics,
  gridCapacity: number,
): PdfPageLayout[] {
  return plan.flatMap((page): PdfPageLayout[] => {
    if (page.kind === "photo") {
      return layoutPhotoPages(page.artwork, page.photo, fields, metrics);
    }
    if (page.kind === "grid") {
      return [layoutGridPage(page.artworks, fields, metrics, gridCapacity)];
    }
    return [{ kind: "empty" }];
  });
}
