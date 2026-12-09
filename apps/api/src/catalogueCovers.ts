// The dashboard card's cover URL, derived on every list read.
//
// The rule is the earliest-created **live** Artwork that has a usable photo:
// its order-0 photo at the `medium` variant. The live list's own order is
// `createdAt` then id, so a cover is stable until the Catalogue's works move.
// A draft is live — the dashboard is the member's view — and a soft-deleted
// work never contributes. A work with no photo is skipped in favour of the
// next live work with one.
//
// One ordered read answers the cover for every row: the query is narrowed to
// the caller's catalogue ids and the reduction to the first row per catalogue
// happens in memory, so the dashboard stays a constant number of queries
// however many cards it draws. Nothing is stored and no object is fetched;
// the URL is the authenticated media proxy path, never a public object URL.

import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  artworks as artworksTable,
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
} from "@arcula/db";
import { db } from "./db";
import {
  extensionFor,
  finalPhotoKey,
  mediaNamespaceOf,
  mediaUrl,
} from "./media/keys";

/** The catalogue facts the key algebra needs. A row is enough; the caller
 *  already holds the whole catalogue read. */
interface CoverCatalogue {
  id: string;
  mediaNamespaceId: string | null;
  userId: string;
}

/**
 * The cover URL of every named Catalogue that has one, in one ordered read.
 * A Catalogue with no live work whose order-0 photo has a `medium` variant is
 * absent from the map, so the caller omits the key and the card keeps its
 * monogram.
 */
export async function catalogueCoverUrls(
  catalogues: readonly CoverCatalogue[],
): Promise<Map<string, string>> {
  if (catalogues.length === 0) return new Map();

  const rows = await db
    .select({
      catalogueId: artworksTable.catalogueId,
      artworkId: artworksTable.id,
      photoId: artworkPhotosTable.id,
      contentType: artworkPhotoVariantsTable.contentType,
    })
    .from(artworksTable)
    // The primary photo is order 0, and a photo without a medium variant
    // cannot name an object: the inner joins make that work look photo-less,
    // so the next live work with a usable photo can supply the cover.
    .innerJoin(
      artworkPhotosTable,
      and(
        eq(artworkPhotosTable.artworkId, artworksTable.id),
        eq(artworkPhotosTable.order, 0),
      ),
    )
    .innerJoin(
      artworkPhotoVariantsTable,
      and(
        eq(artworkPhotoVariantsTable.parentKind, "photo"),
        eq(artworkPhotoVariantsTable.parentId, artworkPhotosTable.id),
        eq(artworkPhotoVariantsTable.key, "medium"),
      ),
    )
    .where(
      and(
        inArray(
          artworksTable.catalogueId,
          catalogues.map((catalogue) => catalogue.id),
        ),
        isNull(artworksTable.deletedAt),
      ),
    )
    .orderBy(
      asc(artworksTable.catalogueId),
      asc(artworksTable.createdAt),
      asc(artworksTable.id),
    );

  const byId = new Map(
    catalogues.map((catalogue) => [catalogue.id, catalogue]),
  );
  const covers = new Map<string, string>();
  // A catalogue is decided by its first candidate row, whether or not that row
  // yields a URL: a malformed earliest work must not silently promote a later
  // work's photo, because the rule names the earliest work with a photo.
  const decided = new Set<string>();
  for (const row of rows) {
    if (decided.has(row.catalogueId)) continue;
    decided.add(row.catalogueId);

    const catalogue = byId.get(row.catalogueId);
    if (catalogue === undefined) continue;

    // The stored variant's content type is the extension's only source. A null
    // or unaccepted type is a malformed row: omit the cover (the card falls
    // back to the monogram) rather than emit a URL that would 404, and rather
    // than fail the whole dashboard list over one legacy photo.
    const ext = extensionFor(row.contentType ?? undefined);
    if (ext === null) continue;

    covers.set(
      catalogue.id,
      mediaUrl(
        finalPhotoKey(
          mediaNamespaceOf(catalogue),
          catalogue.id,
          row.artworkId,
          row.photoId,
          "medium",
          ext,
        ),
      ),
    );
  }
  return covers;
}
