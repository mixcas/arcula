/**
 * The dashboard card's mosaic layout, as pure data: how many tiles the count
 * draws and how they are arranged.
 *
 * The layout is chosen from the surviving tiles and never leaves an empty
 * cell: one fills the panel, two are equal columns, three put the newest large
 * on the left with two stacked on the right, and four or more form a 2×2 grid
 * in reading order. DESIGN.md ("The frontend") owns the rule; the card renders
 * this mapping and the page suite checks that it does.
 *
 * Every track is `minmax(0, 1fr)`, never a bare `1fr`: a grid item's automatic
 * minimum is its intrinsic size, so a plain fraction grows to the square
 * photo's size. Vertically that pushes the bottom row out of the panel, which
 * is shorter than the photo; horizontally it widens a column on a narrow
 * panel. The zero minimum makes the tracks share the panel exactly, so one
 * spelling covers both axes, and `cover` then crops each tile to its cell.
 */

/** The one spelling of a track that shares its axis exactly. */
const TRACK = "minmax(0, 1fr)";

/** One cell arrangement: how many tracks each axis has, and whether the first
 *  tile spans both rows (the three-tile layout). */
export interface MosaicLayout {
  readonly columns: number;
  readonly rows: number;
  readonly newestSpansRows: boolean;
}

/** The inline grid shell for a layout. The track count comes from the layout,
 *  so this is the only place the track string is written. */
export interface MosaicGridStyle {
  readonly position: "absolute";
  readonly inset: 0;
  readonly display: "grid";
  readonly gap: number;
  readonly gridTemplateColumns: string;
  readonly gridTemplateRows: string;
}

/** The arrangement for `tiles` surviving covers. Zero is a total answer — no
 *  tracks — although the card renders no mosaic then. */
export function mosaicLayout(tiles: number): MosaicLayout {
  if (tiles <= 0) return { columns: 0, rows: 0, newestSpansRows: false };
  if (tiles === 1) return { columns: 1, rows: 1, newestSpansRows: false };
  if (tiles === 2) return { columns: 2, rows: 1, newestSpansRows: false };
  if (tiles === 3) return { columns: 2, rows: 2, newestSpansRows: true };
  return { columns: 2, rows: 2, newestSpansRows: false };
}

const tracks = (count: number): string =>
  Array.from({ length: count }, () => TRACK).join(" ");

/** The inline grid shell the card paints. */
export function mosaicGridStyle(layout: MosaicLayout): MosaicGridStyle {
  return {
    position: "absolute",
    inset: 0,
    display: "grid",
    gap: 2,
    gridTemplateColumns: tracks(layout.columns),
    gridTemplateRows: tracks(layout.rows),
  };
}
