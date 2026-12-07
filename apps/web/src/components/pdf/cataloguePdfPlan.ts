/**
 * The Catalogue PDF's page plan, as pure data.
 *
 * The document's structure has no library underneath it, so this is the part
 * the renderer must not re-decide: which works are in the export, the order
 * they appear in, which page each becomes, and the single empty page for a
 * catalogue with nothing to print. See `docs/specs/pdf-export.md`.
 */

import {
  sortPhotos,
  type Artwork,
  type ArtworkPhoto,
  type PdfCatalogueSort,
} from "@arcula/shared";

/** At most three photos per Artwork, in stored order. */
const PHOTOS_PER_ARTWORK = 3;

/** Six no-photo works per grid page (2 columns × 3 rows) when nothing shrinks it. */
const GRID_BLOCK_COUNT = 6;

export type CataloguePdfPage =
  | { kind: "photo"; artwork: Artwork; photo: ArtworkPhoto }
  | { kind: "grid"; artworks: Artwork[] }
  | { kind: "empty" };

/** How many no-photo works one grid page holds, as the geometry resolved it. */
export interface WorkListPdfPlanOptions {
  /** Defaults to the design's six; #474 derives it from the field set's height. */
  gridCapacity?: number;
}

/** A Catalogue's plan also names the order its saved settings chose. */
export interface CataloguePdfPlanOptions extends WorkListPdfPlanOptions {
  /** Defaults to artist then title, the Catalogue's shipped order. */
  sort?: PdfCatalogueSort;
}

const gridCapacityOf = (options: WorkListPdfPlanOptions): number =>
  Math.max(1, Math.floor(options.gridCapacity ?? GRID_BLOCK_COUNT));

/**
 * The second argument is an options object; the bare sort string is the
 * positional spelling #477 introduced and is still accepted.
 */
const planOptionsOf = (
  options: CataloguePdfPlanOptions | PdfCatalogueSort,
): CataloguePdfPlanOptions =>
  typeof options === "string" ? { sort: options } : options;

/** One collator for the whole document: case- and accent-insensitive, numeric. */
const collator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

/**
 * Published and live only. An absent `status` reads as `published`, and an
 * absent or `null` `deletedAt` reads as live — the model's rules everywhere.
 */
export const isExportableArtwork = (artwork: Artwork): boolean =>
  (artwork.status ?? "published") === "published" && !artwork.deletedAt;

/** A raw id comparison: ids are opaque, so only equality and order matter. */
const idOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Artist name, then title, with the id making an exact tie stable. */
const compareArtistThenTitle = (a: Artwork, b: Artwork): number =>
  collator.compare(a.artistName, b.artistName) ||
  collator.compare(a.title, b.title) ||
  idOrder(a.id, b.id);

/** Title, then the same artist-then-title tie-break for equal titles. */
const compareTitle = (a: Artwork, b: Artwork): number =>
  collator.compare(a.title, b.title) || compareArtistThenTitle(a, b);

/**
 * The comparable year inside a free-text date of creation, or null.
 *
 * `dateOfCreation` is free text by design ("circa 1889", "1888–1890",
 * "Spring 1890"), so no calendar parser can be trusted: the first four-digit
 * run is the year the work is filed under. That is deterministic, needs no
 * locale or time zone, and reads a circa or a range from its first year. A
 * value with no four-digit run ("n.d.", "", absent) is undated.
 */
const artworkYear = (dateOfCreation: string | undefined): number | null => {
  const match = /\d{4}/.exec(dateOfCreation ?? "");
  return match ? Number(match[0]) : null;
};

/**
 * Newest or oldest first by derived year, with undated works always last.
 *
 * The direction applies only to the year, never to the tie-break: two works
 * with the same year (or two undated works) stay in artist-then-title order
 * whichever way the dates run, so the document is stable. Undated works are
 * last in both directions rather than at the "end" the direction would imply:
 * a reader looking for a date never finds an undated work first.
 */
const compareByDate =
  (direction: 1 | -1) =>
  (a: Artwork, b: Artwork): number => {
    const aYear = artworkYear(a.dateOfCreation);
    const bYear = artworkYear(b.dateOfCreation);

    if (aYear === null && bYear !== null) return 1;
    if (aYear !== null && bYear === null) return -1;
    if (aYear !== null && bYear !== null) {
      const byYear = (aYear - bYear) * direction;
      if (byYear !== 0) return byYear;
    }

    return compareArtistThenTitle(a, b);
  };

/** The one comparator each Catalogue order maps to. */
export const comparatorFor = (
  sort: PdfCatalogueSort,
): ((a: Artwork, b: Artwork) => number) => {
  switch (sort) {
    case "title":
      return compareTitle;
    case "date-desc":
      return compareByDate(-1);
    case "date-asc":
      return compareByDate(1);
    default:
      return compareArtistThenTitle;
  }
};

/**
 * The pages of one work list in reading order.
 *
 * Every work with photos contributes up to three photo pages in the order it
 * was handed, and the works without photos are collected into grid pages of six
 * — but a photo work flushes the grid run before it, and the run in progress is
 * flushed before the next photo work. Both kinds therefore keep the order they
 * were handed, and a partial grid is never deferred past a photo page. A work
 * belongs to exactly one of those groups. Nothing in the list yields one empty
 * page rather than an empty document.
 *
 * The list is taken as given: each caller decides its own membership and order
 * (the Catalogue's published, sorted works; a Selection's live works in the
 * curator's order), so this is the one page-building rule both exports share.
 */
export function buildWorkListPdfPages(
  works: Artwork[],
  options: WorkListPdfPlanOptions = {},
): CataloguePdfPage[] {
  const pages: CataloguePdfPage[] = [];
  const capacity = gridCapacityOf(options);
  let gridRun: Artwork[] = [];

  const flushGridRun = (): void => {
    for (let index = 0; index < gridRun.length; index += capacity) {
      pages.push({
        kind: "grid",
        artworks: gridRun.slice(index, index + capacity),
      });
    }
    gridRun = [];
  };

  for (const artwork of works) {
    const photos = sortPhotos(artwork.photos).slice(0, PHOTOS_PER_ARTWORK);
    if (photos.length === 0) {
      gridRun.push(artwork);
      continue;
    }
    flushGridRun();
    for (const photo of photos) {
      pages.push({ kind: "photo", artwork, photo });
    }
  }

  flushGridRun();

  return pages.length > 0 ? pages : [{ kind: "empty" }];
}

/**
 * The pages of one Catalogue in reading order.
 *
 * Every exportable work with photos contributes up to three photo pages in the
 * one sorted order, and the works without photos become grid pages of six in
 * that same order. A work belongs to exactly one of those groups. Nothing
 * exportable yields one empty page rather than an empty document.
 *
 * The order is the saved setting, defaulting to artist then title. Membership
 * never changes with it: a Catalogue prints published, live works under every
 * order, and the sort works on a copy so the caller's list is left untouched.
 */
export function buildCataloguePdfPlan(
  artworks: Artwork[],
  options: CataloguePdfPlanOptions | PdfCatalogueSort = {},
): CataloguePdfPage[] {
  const { sort = "artist-title", gridCapacity } = planOptionsOf(options);
  return buildWorkListPdfPages(
    artworks.filter(isExportableArtwork).sort(comparatorFor(sort)),
    { gridCapacity },
  );
}

/**
 * The plan's photo pages — what the viewer counts for the large-export warning.
 * Grid and empty pages do not cost image memory; progress counts the distinct
 * photos those pages schedule.
 */
export const photoPageCount = (pages: CataloguePdfPage[]): number =>
  pages.filter((page) => page.kind === "photo").length;
