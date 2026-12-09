// The dashboard card's covers, derived on every list read.
//
// The rule is the four most recently created **live** Artworks of a Catalogue,
// newest first (`createdAt` descending, ties by `id` descending), each
// contributing its primary (`order = 0`) photo's `square_sm` Variant. A draft
// is live — the dashboard is the member's view — and a soft-deleted work never
// contributes. A candidate that cannot supply a usable URL is skipped rather
// than deciding the Catalogue: a work with no photo, a primary photo with no
// `square_sm` Variant, and a Variant whose content type names no object all
// fall through so an older work backfills. The array stays as full as the
// Catalogue allows: shorter than four when fewer works are usable, empty when
// none is.
//
// One ordered, bounded read answers the covers for every row: a window ranks
// each Catalogue's usable candidates, so only four per Catalogue ever leave
// Postgres and the dashboard stays a constant number of queries however many
// cards it draws. The reduction to URLs happens in memory. Nothing is stored
// and no object is fetched; the URL is the authenticated media proxy path at
// `square_sm`, never a public object URL and never a larger Variant.

import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  artworks as artworksTable,
  artworkPhotoVariants as artworkPhotoVariantsTable,
  artworkPhotos as artworkPhotosTable,
} from "@arcula/db";
import { db } from "./db";
import {
  MEDIA_CONTENT_TYPES,
  extensionFor,
  finalPhotoKey,
  mediaNamespaceOf,
  mediaUrl,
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
 * The covers of every named Catalogue, in one ordered read. An absent key and
 * an empty array mean the same thing to the caller — no usable candidate — but
 * the map omits a Catalogue rather than storing its empty list.
 */
export async function catalogueCoverUrls(
  catalogues: readonly CoverCatalogue[],
): Promise<Map<string, string[]>> {
  if (catalogues.length === 0) return new Map();

  // Rank only usable candidates: the inner joins drop a work with no primary
  // photo and a primary photo with no `square_sm` Variant, and the content-type
  // allowlist drops a Variant that could not name an object. Ranking after
  // those filters is what lets an older work backfill instead of the window
  // being spent on a candidate that yields no URL.
  const ranked = db
    .select({
      catalogueId: sql<string>`${artworksTable.catalogueId}`.as("catalogueId"),
      artworkId: sql<string>`${artworksTable.id}`.as("artworkId"),
      photoId: sql<string>`${artworkPhotosTable.id}`.as("photoId"),
      contentType: sql<
        string | null
      >`${artworkPhotoVariantsTable.contentType}`.as("contentType"),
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
          ...MEDIA_CONTENT_TYPES,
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
      rank: ranked.rank,
    })
    .from(ranked)
    .where(lte(ranked.rank, COVER_LIMIT))
    .orderBy(asc(ranked.catalogueId), asc(ranked.rank));

  const byId = new Map(
    catalogues.map((catalogue) => [catalogue.id, catalogue]),
  );
  const covers = new Map<string, string[]>();
  for (const row of rows) {
    const catalogue = byId.get(row.catalogueId);
    if (catalogue === undefined) continue;

    // The SQL allowlist already admitted only a content type that maps to an
    // extension; this keeps the key builder honest if that ever changes.
    const ext = extensionFor(row.contentType ?? undefined);
    if (ext === null) continue;

    const urls = covers.get(catalogue.id) ?? [];
    urls.push(
      mediaUrl(
        finalPhotoKey(
          mediaNamespaceOf(catalogue),
          catalogue.id,
          row.artworkId,
          row.photoId,
          "square_sm",
          ext,
        ),
      ),
    );
    covers.set(catalogue.id, urls);
  }
  return covers;
}
