/**
 * The one pure resolver both PDF exports use to build the renderer's inputs.
 *
 * It answers the document's title, its resolved printed field set, its page
 * plan and the strings the pages draw. The Catalogue and the Selection differ
 * in exactly two facts — which works are in the plan and which order they
 * keep — so the resolver names the document kind and delegates membership and
 * order to the existing plans.
 *
 * Pure by construction: no React, no react-pdf, no DOM. #474 can grow the
 * geometry from the settings it returns without a second entry point.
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
import { buildSelectionPdfPlan } from "./selectionPdfPlan";

/** The facts a caller has after its own read: no settings defaulting yet. */
export interface PdfDocumentFacts {
  kind: PdfDocumentKind;
  /** The document's own name: the Catalogue's or the Selection's. */
  title: string;
  works: Artwork[];
  /** What the source Catalogue records, already resolved from its Kind. */
  sourceEnabled: ArtworkFieldStates;
  /** The entity's stored settings, or null when it was never configured. */
  settings: PdfSettings | null;
}

/**
 * What the renderer needs, plus the settings the later layout slices consume.
 *
 * `enabledFields` is the whole registry resolved; `fields` is the subset the
 * current document draws, split into its two columns.
 */
export interface ResolvedPdfDocument {
  title: string;
  settings: PdfSettings;
  enabledFields: ArtworkFieldStates;
  fields: PrintedArtworkFields;
  pages: CataloguePdfPage[];
  texts: string[];
}

/**
 * Resolve one document.
 *
 * The Catalogue prints published, live works in artist-then-title order; the
 * Selection keeps the curator's order and includes Drafts, dropping only a
 * work deleted in its Catalogue. Both rules live in the plans; this function
 * chooses between them and never re-decides either.
 */
export function resolvePdfDocument(
  facts: PdfDocumentFacts,
): ResolvedPdfDocument {
  const settings = resolvePdfSettings(facts.kind, facts.settings);
  const enabledFields = resolvePdfFields(facts.sourceEnabled, settings);
  const fields = printedArtworkFields(enabledFields);
  const pages =
    facts.kind === "catalogue"
      ? buildCataloguePdfPlan(facts.works)
      : buildSelectionPdfPlan(facts.works);

  return {
    title: facts.title,
    settings,
    enabledFields,
    fields,
    pages,
    texts: pdfTexts(facts.title, pages, fields),
  };
}
