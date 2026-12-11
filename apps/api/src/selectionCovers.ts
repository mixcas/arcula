// The Selections list's card covers, derived on every list read.
//
// The dashboard's `catalogueCovers.ts` answers "the four most recent works";
// this read answers a different question: a Selection is a curated sequence, so
// the covers are the first four works in the curator's order
// (`selection_works.position`, then `artworkId` exactly as `readSelectionWorks`
// orders them) that have a usable primary `square_sm` Variant.
//
// Ranking happens after the joins, not before, for the same reason the
// dashboard's does: a work with no primary photo, or a photo whose `square_sm`
// Variant is missing or names no photo object, must not spend one of the four
// slots — the next work backfills it.
//
// The URLs are catalogue-scoped on purpose. This list is member-only, so a
// Draft's photo is already readable through the Catalogue's own media scope; a
// future public surface would need the Selection's scope so a Draft shown by a
// public Selection can load. Nothing is stored and no object is fetched.

import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  artworks as artworksTable,
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
  selectionWorks as selectionWorksTable,
} from "@arcula/db";
import type { CatalogueRow } from "./authorize";
import { db } from "./db";
import {
  PHOTO_CONTENT_TYPES,
  extensionFor,
  finalPhotoKey,
  mediaNamespaceOf,
  mediaUrl,
  type PhotoContentType,
} from "./media/keys";

/** The most covers a Selection card draws. */
const COVER_LIMIT = 4;

/**
 * The covers of every named Selection — the empty array when nothing is
 * usable — in one ordered read. A caller never coalesces: absence has one
 * encoding, the empty array, and every requested id is present.
 */
export async function selectionCoverUrls(
  catalogue: CatalogueRow,
  selectionIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (selectionIds.length === 0) return new Map();

  const ranked = db
    .select({
      selectionId: sql<string>`${selectionWorksTable.selectionId}`.as(
        "selectionId",
      ),
      artworkId: sql<string>`${artworksTable.id}`.as("artworkId"),
      photoId: sql<string>`${artworkPhotosTable.id}`.as("photoId"),
      contentType:
        sql<PhotoContentType>`${artworkPhotoVariantsTable.contentType}`.as(
          "contentType",
        ),
      rank: sql<number>`row_number() over (
        partition by ${selectionWorksTable.selectionId}
        order by ${selectionWorksTable.position} asc, ${artworksTable.id} asc
      )`.as("rank"),
    })
    .from(selectionWorksTable)
    .innerJoin(
      artworksTable,
      and(
        eq(artworksTable.id, selectionWorksTable.artworkId),
        isNull(artworksTable.deletedAt),
      ),
    )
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
        eq(artworkPhotoVariantsTable.key, "square_sm"),
        inArray(artworkPhotoVariantsTable.contentType, [
          ...PHOTO_CONTENT_TYPES,
        ]),
      ),
    )
    .where(inArray(selectionWorksTable.selectionId, [...selectionIds]))
    .as("ranked_selection_covers");

  const rows = await db
    .select({
      selectionId: ranked.selectionId,
      artworkId: ranked.artworkId,
      photoId: ranked.photoId,
      contentType: ranked.contentType,
    })
    .from(ranked)
    .where(lte(ranked.rank, COVER_LIMIT))
    .orderBy(asc(ranked.selectionId), asc(ranked.rank));

  const namespaceId = mediaNamespaceOf(catalogue);
  const covers = new Map<string, string[]>(
    selectionIds.map((selectionId) => [selectionId, []]),
  );
  for (const row of rows) {
    covers
      .get(row.selectionId)!
      .push(
        mediaUrl(
          finalPhotoKey(
            namespaceId,
            catalogue.id,
            row.artworkId,
            row.photoId,
            "square_sm",
            extensionFor(row.contentType),
          ),
        ),
      );
  }
  return covers;
}
