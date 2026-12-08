/**
 * The PDF export run.
 *
 * The document is generated in the browser: build the page plan, convert its
 * photos, register the fallback families for the characters the document
 * draws, then render once with `pdf().toBlob()`. There is no server-side
 * generation and no stored file.
 *
 * There is one run for both documents. A caller supplies the work-list-shaped
 * facts the renderer needs — a title, the printed field set, the page plan, the
 * strings those pages draw and the read that asks whether access is still
 * there — and `exportCatalogue` / `exportSelection` are the two adapters that
 * resolve them from their own document. The photo pipeline, the abort
 * semantics and the access error are therefore shared, not copied.
 *
 * Converted photos live only until the render resolves. The document holds the
 * JPEGs themselves — the renderer takes a `Blob` — so nothing here has to be
 * revoked: once `toBlob()` answers, the document and every photo in it are
 * unreachable. A cancel or a lost access ends the run before the render, and
 * the same is true of the half-converted photos.
 */

import { createElement } from "react";
import { pdf } from "@react-pdf/renderer";

import {
  resolveArtworkFields,
  type Artwork,
  type Catalogue,
  type PdfCrop,
  type PdfPageSize,
} from "@arcula/shared";

import type { AccessOutcome } from "./cataloguePdfAccess";
import { recheckCatalogueAccess } from "./cataloguePdfAccess";
import { CataloguePdf } from "./cataloguePdfDocument";
import { loadFallbackFamilies } from "./fallbackFonts";
import {
  resolvePdfDocument,
  type ResolvedPdfDocument,
} from "./pdfDocumentResolver";
import {
  preparePhotos,
  scheduledPhotos,
  throwIfAborted,
} from "./photoPipeline";

export interface CataloguePdfResult {
  blob: Blob;
  pages: number;
}

export interface ExportOptions {
  /** Aborted by a cancel, an unmount or a superseded export. */
  signal?: AbortSignal;
  /** Progress over distinct scheduled photos; `0 of total` first. */
  onProgress?: (done: number, total: number) => void;
  /** The photos are ready and the renderer is about to run; cancel is too late. */
  onRendering?: () => void;
}

/** The facts the one document component needs, resolved by either adapter. */
type WorkListPdfDocument = Pick<
  ResolvedPdfDocument,
  "title" | "cover" | "pages" | "texts"
> & {
  /** The source Catalogue's name, when the Selection credits it. */
  catalogueName?: string;
  /** The portrait page size the saved settings named. */
  pageSize: PdfPageSize;
  /** How the saved settings fit a photo to its box. */
  crop: PdfCrop;
  /**
   * Asked after a refused photo. Resolves `continue` when the object is truly
   * missing and a viewer state when the reader's access has changed.
   */
  recheckAccess: () => Promise<AccessOutcome>;
};

/**
 * Render one work-list document and answer the file.
 *
 * Throws `CataloguePdfAccessError` when a refused photo turns out to mean the
 * reader's access is gone, and `AbortError` when the run was cancelled; the
 * viewer maps the first to its locked/private/notFound state and ignores the
 * second.
 */
export async function exportWorkList(
  document: WorkListPdfDocument,
  options: ExportOptions = {},
): Promise<CataloguePdfResult> {
  const {
    title,
    catalogueName,
    cover,
    pageSize,
    crop,
    pages,
    texts,
    recheckAccess,
  } = document;

  const photoSources = await preparePhotos(scheduledPhotos(pages), {
    signal: options.signal,
    recheckAccess,
    onProgress: options.onProgress,
  });

  // The photos are the slow half; a run cancelled while they were converting
  // must not go on to spend a whole render on a document nobody wants.
  throwIfAborted(options.signal);

  const fallbackFamilies = await loadFallbackFamilies(texts, options.signal);
  throwIfAborted(options.signal);

  // Preflight is over. The renderer is atomic, so from here a cancel has no
  // meaning and the viewer disables it.
  options.onRendering?.();

  const element = createElement(CataloguePdf, {
    title,
    catalogueName,
    cover,
    pageSize,
    crop,
    pages,
    fallbackFamilies,
    photoSources,
  }) as Parameters<typeof pdf>[0];
  const blob = await pdf(element).toBlob();

  return { blob, pages: pages.length };
}

/**
 * Render the Catalogue and answer the file.
 *
 * The Catalogue adapter: the one resolver filters to published, live works,
 * orders them by the Catalogue's saved sort and applies its stored PDF
 * settings. Its source fields come from the same deviations both a member's
 * read and a visitor's carry, so the document and the fallback font's
 * character set agree.
 */
export async function exportCatalogue(
  catalogue: Catalogue,
  artworks: Artwork[],
  options: ExportOptions = {},
): Promise<CataloguePdfResult> {
  const resolved = resolvePdfDocument({
    kind: "catalogue",
    title: catalogue.name,
    description: catalogue.description,
    works: artworks,
    sourceEnabled: resolveArtworkFields(catalogue.kind, catalogue.artworkFields)
      .enabled,
    settings: catalogue.pdfSettings ?? null,
  });

  return exportWorkList(
    {
      title: resolved.title,
      cover: resolved.cover,
      pageSize: resolved.settings.pageSize,
      crop: resolved.settings.crop,
      pages: resolved.pages,
      texts: resolved.texts,
      recheckAccess: () => recheckCatalogueAccess(catalogue.id),
    },
    options,
  );
}
