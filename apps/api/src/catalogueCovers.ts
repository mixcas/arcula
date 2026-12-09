// The dashboard card's covers, derived on every list read.
//
// The selection rule — which works, which photo, which Variant, and what is
// skipped — is stated in DESIGN.md ("The frontend"). This module owns the
// query that applies it: one bounded, ranked read for every catalogue the
// caller sees, so only four candidates per catalogue leave Postgres and the
// dashboard stays a constant number of queries however many cards it draws.
// The reduction to authenticated proxy URLs happens in memory; nothing is
// stored and no object is fetched.

import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  artworks as artworksTable,
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
} from "@arcula/db";
import { db } from "./db";
import {
  PHOTO_CONTENT_TYPES,
  extensionFor,
  finalPhotoKey,
  mediaNamespaceOf,
  mediaUrl,
  type PhotoContentType,
} from "./media/keys";

/** The most covers a dashboard card draws. */
const COVER_LIMIT = 4;

/** The catalogue facts the key algebra needs. A row is enough; the caller
 *  already holds the whole catalogue read. */
interface CoverCatalogue {
  id: string;
  mediaNamespaceId: string | null;
  userId: string;
}

/**
 * The covers of every named Catalogue — the empty array when nothing is
 * usable — in one ordered read. A caller never coalesces: absence has one
 * encoding, the empty array, and every requested id is present.
 */
export async function catalogueCoverUrls(
  catalogues: readonly CoverCatalogue[],
): Promise<Map<string, string[]>> {
  if (catalogues.length === 0) return new Map();

  // Rank only usable candidates: the inner joins drop a work with no primary
  // photo and a primary photo with no `square_sm` Variant, and the photo
  // content-type allowlist drops a Variant that could not name an object.
  // Ranking after those filters is what lets an older work backfill instead of
  // the window being spent on a candidate that yields no URL.
  const ranked = db
    .select({
      catalogueId: sql<string>`${artworksTable.catalogueId}`.as("catalogueId"),
      artworkId: sql<string>`${artworksTable.id}`.as("artworkId"),
      photoId: sql<string>`${artworkPhotosTable.id}`.as("photoId"),
      contentType:
        sql<PhotoContentType>`${artworkPhotoVariantsTable.contentType}`.as(
          "contentType",
        ),
      rank: sql<number>`row_number() over (
        partition by ${artworksTable.catalogueId}
        order by ${artworksTable.createdAt} desc, ${artworksTable.id} desc
      )`.as("rank"),
    })
    .from(artworksTable)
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
    .where(
      and(
        inArray(
          artworksTable.catalogueId,
          catalogues.map((catalogue) => catalogue.id),
        ),
        isNull(artworksTable.deletedAt),
      ),
    )
    .as("ranked_covers");

  const rows = await db
    .select({
      catalogueId: ranked.catalogueId,
      artworkId: ranked.artworkId,
      photoId: ranked.photoId,
      contentType: ranked.contentType,
    })
    .from(ranked)
    .where(lte(ranked.rank, COVER_LIMIT))
    .orderBy(asc(ranked.catalogueId), asc(ranked.rank));

  const byId = new Map(
    catalogues.map((catalogue) => [catalogue.id, catalogue]),
  );
  const covers = new Map<string, string[]>(
    catalogues.map((catalogue) => [catalogue.id, []]),
  );
  for (const row of rows) {
    const catalogue = byId.get(row.catalogueId);
    if (catalogue === undefined) continue;

    covers
      .get(catalogue.id)!
      .push(
        mediaUrl(
          finalPhotoKey(
            mediaNamespaceOf(catalogue),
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
