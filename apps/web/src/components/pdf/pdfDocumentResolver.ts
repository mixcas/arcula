/**
 * The one pure resolver both PDF exports use to build the renderer's inputs.
 *
 * It answers the document's title, its resolved printed field set, its derived
 * page geometry, the pages the renderer draws and the strings those pages use.
 * The Catalogue and the Selection differ in exactly two facts — which works are
 * in the plan and which order they keep — so the resolver names the document
 * kind and delegates membership and order to the existing plans.
 *
 * Pure by construction: no React, no react-pdf, no DOM.
 */

import {
  resolvePdfFields,
  resolvePdfSettings,
  type Artwork,
  type ArtworkFieldStates,
  type PdfDocumentKind,
  type PdfSettings,
} from "@arcula/shared";

import {
  buildCataloguePdfPlan,
  type CataloguePdfPage,
} from "./cataloguePdfPlan";
import {
  pdfTexts,
  printedArtworkFields,
  type PrintedArtworkFields,
} from "./cataloguePdfPreflight";
import { pdfPageMetrics, type PdfPageMetrics } from "./pdfGeometry";
import {
  gridCapacityFor,
  layoutPdfPages,
  type PdfPageLayout,
} from "./pdfPageLayout";
import { buildSelectionPdfPlan } from "./selectionPdfPlan";

/** The facts a caller has after its own read: no settings defaulting yet. */
export interface PdfDocumentFacts {
  kind: PdfDocumentKind;
  /** The document's own name: the Catalogue's or the Selection's. */
  title: string;
  /** The entity's description, printed by the cover when it is on. */
  description?: string;
  /**
   * The source Catalogue's name. A Selection may credit it on the cover and
   * in every page header; a Catalogue has no second name.
   */
  catalogueName?: string;
  works: Artwork[];
  /** What the source Catalogue records, already resolved from its Kind. */
  sourceEnabled: ArtworkFieldStates;
  /** The entity's stored settings, or null when it was never configured. */
  settings: PdfSettings | null;
}

/** The cover page's facts: the entity's name and its description, if any. */
export interface PdfCover {
  name: string;
  description?: string;
  /** The source Catalogue's name, when the Selection asked to credit it. */
  catalogueName?: string;
}

/**
 * What the renderer needs, all of it decided here.
 *
 * `enabledFields` is the whole registry resolved; `fields` is the printable
 * metadata rows (Title and Artist Name leading, registry order after them).
 * `geometry` is the page's derived point geometry, `pages` the rendered pages
 * (a long metadata block adds a continuation page), and `texts` every string
 * whose characters the fallback font must cover.
 */
export interface ResolvedPdfDocument {
  title: string;
  settings: PdfSettings;
  cover: PdfCover | null;
  /** The source Catalogue's name to print, when the Selection asked for it. */
  catalogueName?: string;
  enabledFields: ArtworkFieldStates;
  fields: PrintedArtworkFields;
  geometry: PdfPageMetrics;
  pages: PdfPageLayout[];
  texts: string[];
}

/** The no-photo works a plan's grid pages print, for the capacity question. */
const gridWorksOf = (plan: readonly CataloguePdfPage[]): Artwork[] =>
  plan.flatMap((page) => (page.kind === "grid" ? page.artworks : []));

/**
 * Resolve one document.
 *
 * The Catalogue prints published, live works in its saved order (artist then
 * title by default); the Selection keeps the curator's order and includes
 * Drafts, dropping only a work deleted in its Catalogue. Both rules live in
 * the plans; this function chooses between them and never re-decides either.
 *
 * The grid capacity is derived from the resolved field set's height after the
 * plan has named its works: one pass to collect them, one to group them. A
 * verbose record therefore gets fewer works per page, down to one.
 */
export function resolvePdfDocument(
  facts: PdfDocumentFacts,
): ResolvedPdfDocument {
  const settings = resolvePdfSettings(facts.kind, facts.settings);
  const enabledFields = resolvePdfFields(facts.sourceEnabled, settings);
  const fields = printedArtworkFields(enabledFields);
  const geometry = pdfPageMetrics(settings.pageSize);
  // The Catalogue plan takes only the four Catalogue orders. A validated
  // Catalogue value never names `position`; the guard keeps an unvalidated
  // caller from handing the Catalogue plan an order it cannot express, and the
  // Catalogue default is the safe reading. A Selection keeps `position` or one
  // of the shared orders and its plan handles both.
  const sort = settings.sort === "position" ? "artist-title" : settings.sort;
  const buildPlan = (gridCapacity?: number): CataloguePdfPage[] =>
    facts.kind === "catalogue"
      ? buildCataloguePdfPlan(facts.works, { sort, gridCapacity })
      : buildSelectionPdfPlan(facts.works, {
          sort: settings.sort,
          gridCapacity,
        });

  const nominated = buildPlan();
  const gridCapacity = gridCapacityFor(
    geometry,
    gridWorksOf(nominated),
    fields,
  );
  const plan = buildPlan(gridCapacity);
  // A Selection can credit the Catalogue it was cut from; a Catalogue has no
  // second name, and `resolvePdfSettings` has already forced the flag off.
  const catalogueName = settings.includeCatalogueName
    ? facts.catalogueName?.trim() || undefined
    : undefined;
  // The cover is name and description only, and it exists whether or not the
  // description does: the setting means what it says.
  const cover: PdfCover | null = settings.cover
    ? {
        name: facts.title,
        ...(catalogueName ? { catalogueName } : {}),
        ...(facts.description?.trim()
          ? { description: facts.description.trim() }
          : {}),
      }
    : null;

  return {
    title: facts.title,
    settings,
    cover,
    catalogueName,
    enabledFields,
    fields,
    geometry,
    pages: layoutPdfPages(plan, fields, geometry, gridCapacity),
    texts: pdfTexts(
      facts.title,
      plan,
      fields,
      cover?.description,
      catalogueName,
    ),
  };
}
