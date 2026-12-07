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
  /** The entity's description, printed by the cover when it is on. */
  description?: string;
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
}

/**
 * What the renderer needs, plus the settings the later layout slices consume.
 *
 * `enabledFields` is the whole registry resolved; `fields` is the subset the
 * current document draws, split into its two columns. `cover` is the page the
 * document prints before the plan, or null when the setting is off.
 */
export interface ResolvedPdfDocument {
  title: string;
  settings: PdfSettings;
  cover: PdfCover | null;
  enabledFields: ArtworkFieldStates;
  fields: PrintedArtworkFields;
  pages: CataloguePdfPage[];
  texts: string[];
}

/**
 * Resolve one document.
 *
 * The Catalogue prints published, live works in its saved order (artist then
 * title by default); the Selection keeps the curator's order and includes
 * Drafts, dropping only a work deleted in its Catalogue. Both rules live in
 * the plans; this function chooses between them and never re-decides either.
 */
export function resolvePdfDocument(
  facts: PdfDocumentFacts,
): ResolvedPdfDocument {
  const settings = resolvePdfSettings(facts.kind, facts.settings);
  const enabledFields = resolvePdfFields(facts.sourceEnabled, settings);
  const fields = printedArtworkFields(enabledFields);
  // `resolvePdfSettings` has already removed the Selection-only `position`
  // order from a Catalogue, so the plan only ever sees a Catalogue order.
  const pages =
    facts.kind === "catalogue"
      ? buildCataloguePdfPlan(
          facts.works,
          settings.sort === "position" ? "artist-title" : settings.sort,
        )
      : buildSelectionPdfPlan(facts.works);
  // The cover is name and description only, and it exists whether or not the
  // description does: the setting means what it says.
  const cover: PdfCover | null = settings.cover
    ? {
        name: facts.title,
        ...(facts.description?.trim()
          ? { description: facts.description.trim() }
          : {}),
      }
    : null;

  return {
    title: facts.title,
    settings,
    cover,
    enabledFields,
    fields,
    pages,
    texts: pdfTexts(facts.title, pages, fields, cover?.description),
  };
}
