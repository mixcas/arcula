/**
 * The Selection PDF's export adapter.
 *
 * It is not a second exporter: `exportWorkList` owns the photo pipeline, the
 * abort semantics and the renderer. This resolves the Selection's document
 * facts through the same pure resolver the Catalogue uses — its own name as
 * the title, the source Catalogue's resolved Artwork fields as the ceiling, a
 * plan in the curator's order with Drafts kept, and the Selection's own stored
 * PDF settings. The works read supplies the photos verbatim, including the
 * `selection` scope that admits a Draft's bytes.
 */

import {
  resolveArtworkFields,
  type Artwork,
  type SelectionPublicRead,
} from "@arcula/shared";

import {
  exportWorkList,
  type CataloguePdfResult,
  type ExportOptions,
} from "./exportCatalogue";
import { resolvePdfDocument } from "./pdfDocumentResolver";
import { recheckSelectionAccess } from "./selectionPdfAccess";

/**
 * Render the Selection and answer the file.
 *
 * `pages` is the curator's order; a Draft is printed, a deleted work is not.
 * The settings travel with the Selection, not its source Catalogue, because a
 * Selection PDF is independent of the Catalogue PDF's choices. The field base
 * is the source Catalogue's Artwork fields, carried on the public Selection
 * read — never that Catalogue's PDF settings — so a visitor's export matches
 * the member's and the VIP document can print more than the public Catalogue
 * PDF.
 */
export async function exportSelection(
  selectionRead: SelectionPublicRead,
  works: Artwork[],
  options: ExportOptions = {},
): Promise<CataloguePdfResult> {
  const { selection } = selectionRead;
  const resolved = resolvePdfDocument({
    kind: "selection",
    title: selection.name,
    catalogueName: selectionRead.catalogueName,
    description: selection.description,
    works,
    sourceEnabled: resolveArtworkFields(
      selectionRead.kind,
      selectionRead.artworkFields,
    ).enabled,
    settings: selection.pdfSettings ?? null,
  });

  return exportWorkList(
    {
      title: resolved.title,
      catalogueName: resolved.catalogueName,
      cover: resolved.cover,
      pageSize: resolved.settings.pageSize,
      crop: resolved.settings.crop,
      pages: resolved.pages,
      texts: resolved.texts,
      recheckAccess: () => recheckSelectionAccess(selection.id),
    },
    options,
  );
}
