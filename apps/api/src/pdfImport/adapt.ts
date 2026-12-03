// Adapting merged model rows to the target Catalogue.
//
// Two rules, both settled in the spec: a field the Catalogue does not record
// is stripped from every row and named in `skippedFields` (the same shape
// CSV's `skippedColumns` gives Review), and a Portfolio fills a blank
// `artistName` with its own name while an explicit attribution stays
// verbatim. The field set is the shared registry's, so the strip cannot drift
// from what the settings card switches.
//
// Pure: no I/O, no Hono, no database.

import {
  ARTWORK_FIELD_KEYS,
  disabledArtworkFieldsIn,
  resolveArtworkFields,
  type ArtworkFieldDeviations,
  type ArtworkFieldKey,
  type CatalogueKind,
} from "@arcula/shared";
import type { MergedArtwork } from "./merge";

export interface PdfCatalogue {
  kind: string;
  name: string;
  artworkFields: ArtworkFieldDeviations | null | undefined;
}

export interface AdaptRowsOutcome {
  rows: MergedArtwork[];
  /** Every field the PDF carried that this Catalogue does not record. */
  skippedFields: ArtworkFieldKey[];
}

/**
 * Strip disabled fields and prefill a Portfolio's artist name.
 *
 * The strip runs on the same `disabledArtworkFieldsIn` predicate the save
 * routes refuse with, then deletes: the import's contract is to land every
 * field the Catalogue records, not to refuse the batch for a field the PDF
 * happened to carry.
 */
export function adaptRows(
  rows: readonly MergedArtwork[],
  catalogue: PdfCatalogue,
): AdaptRowsOutcome {
  const enabled = resolveArtworkFields(
    catalogue.kind as CatalogueKind,
    catalogue.artworkFields ?? null,
  ).enabled;

  const skipped = new Set<ArtworkFieldKey>();
  const adapted = rows.map((row) => {
    const out: MergedArtwork = { ...row };
    const writable = out as Partial<Record<ArtworkFieldKey, unknown>>;
    for (const field of disabledArtworkFieldsIn(enabled, writable)) {
      skipped.add(field);
      delete writable[field];
    }
    if (
      catalogue.kind === "portfolio" &&
      (out.artistName === undefined || out.artistName.trim() === "")
    ) {
      out.artistName = catalogue.name;
    }
    return out;
  });

  return {
    rows: adapted,
    skippedFields: ARTWORK_FIELD_KEYS.filter((field) => skipped.has(field)),
  };
}
