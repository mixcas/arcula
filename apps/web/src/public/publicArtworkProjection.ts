/**
 * The web-side projection of an Artwork for a public page.
 *
 * The API's wire shape deliberately stays unchanged: it still emits the
 * owner's notes, provenance, condition, acquisition price and current value to
 * every reader that can read the row. This module is the page's own boundary —
 * it removes those fields before a work is embedded in the server document or
 * handed to the browser, so a public page cannot carry them even by accident.
 *
 * The fields are visitor-private by product decision, not by type accident, so
 * the list lives in one place and the projected type makes a downstream read of
 * one a compile error.
 */

import type { Artwork } from "@arcula/shared";

export const VISITOR_PRIVATE_ARTWORK_FIELDS = [
  "notes",
  "provenance",
  "condition",
  "acquisitionPrice",
  "currentValue",
] as const;

type PrivateField = (typeof VISITOR_PRIVATE_ARTWORK_FIELDS)[number];

/** An Artwork with the visitor-private fields absent from its type. */
export type PublicArtwork<T extends Artwork = Artwork> = Omit<T, PrivateField>;

/**
 * Remove the visitor-private fields without mutating the read document.
 *
 * A structural copy, not a deletion in place: the caller's parsed document is
 * shared with the code that decided access, and mutating it would make the
 * projection's effect depend on who ran first.
 */
export const projectPublicArtwork = <T extends Artwork>(
  artwork: T,
): PublicArtwork<T> => {
  const {
    notes: _notes,
    provenance: _provenance,
    condition: _condition,
    acquisitionPrice: _acquisitionPrice,
    currentValue: _currentValue,
    ...projected
  } = artwork;
  return projected;
};
