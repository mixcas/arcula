/**
 * A Selection PDF's page plan, as pure data.
 *
 * The Selection is a second entry point over the Catalogue plan's page shapes,
 * never a second exporter: the read already decided membership and order, so
 * this only drops the works deleted in their Catalogue and hands the list to
 * the shared builder. Drafts stay — a Selection shows them on purpose. The
 * default order is the curator's `position`, which is the order the read
 * supplies and the content itself; any other order is a document-only view
 * over a copy, never a change to what the Selection stores.
 */

import type { Artwork, PdfSelectionSort } from "@arcula/shared";

import {
  buildWorkListPdfPages,
  comparatorFor,
  type CataloguePdfPage,
  type WorkListPdfPlanOptions,
} from "./cataloguePdfPlan";

/** A work deleted in its Catalogue leaves the Selection's export. */
const isLiveArtwork = (artwork: Artwork): boolean => !artwork.deletedAt;

/** A Selection's plan also names the order its saved settings chose. */
export interface SelectionPdfPlanOptions extends WorkListPdfPlanOptions {
  /** Defaults to the curator's stored order, which is the input's order. */
  sort?: PdfSelectionSort;
}

/**
 * The pages of one Selection.
 *
 * The order defaults to the input's and `position` keeps it exactly: the works
 * read already sorts by `position`, then artwork id for a duplicated position.
 * Every other order sorts a copy, so the caller's list — and therefore the
 * Selection's stored order — is never touched. A Draft keeps its place; only a
 * deleted work is dropped. An empty Selection is one empty page, as an empty
 * Catalogue is.
 */
export function buildSelectionPdfPlan(
  works: Artwork[],
  options: SelectionPdfPlanOptions = {},
): CataloguePdfPage[] {
  const { sort = "position", gridCapacity } = options;
  const live = works.filter(isLiveArtwork);
  const ordered =
    sort === "position" ? live : [...live].sort(comparatorFor(sort));

  return buildWorkListPdfPages(ordered, { gridCapacity });
}
