// The vision read core: one Artwork photo as bytes and a caption.
//
// `get_artwork_photo` is a tool, but the decision it makes is not a tool's:
// which photo is the default, which Variant the ladder picks, which refusal a
// hidden work answers and what the caption says are all true of any caller
// that wants to see a photo. They live here so the MCP tool is only an
// argument mapper, and so this module carries no MCP type.
//
// The access verdict is `readArtwork`'s, the same read and the same verdict as
// `get_artwork`: a Deleted work, a Draft seen by a non-member and a Private
// Catalogue are one uniform `not-found`, which discloses nothing about which
// refusal it was.

import type { ArtworkRead } from "@arcula/shared";
import { readArtwork } from "./artworkRead";
import { loadCatalogue } from "./authorize";
import { ApiError } from "./errors";
import { extensionFor, finalPhotoKey, mediaNamespaceOf } from "./media/keys";
import { PHOTO_READ_VARIANT_KEYS } from "./media/variants";
import { isObjectMissing, readObject } from "./storage";

/** The neutral image result: base64 bytes, a content type and a caption. */
export interface ArtworkPhotoRead {
  kind: "image";
  data: string;
  mimeType: string;
  caption: string;
}

/** One photo's Variants in the read's preference order, skipping absent rungs. */
function variantsInReadOrder(
  photo: ArtworkRead["photos"][number],
): ArtworkRead["photos"][number]["variants"] {
  return PHOTO_READ_VARIANT_KEYS.flatMap((key) => {
    const variant = photo.variants.find((candidate) => candidate.key === key);
    return variant === undefined ? [] : [variant];
  });
}

/**
 * Read one photo of a work as an image.
 *
 * The work is loaded through `readArtwork`, so the verdict is the record
 * read's: only an `ok` read of a work that is not Deleted proceeds. `entryId`
 * names a photo; omitted, the work's first photo by order (its primary image)
 * is chosen. The `large` Variant is preferred, then `medium`, then `square_lg`;
 * a recorded rung whose object is missing steps down exactly as an absent rung
 * does, and the original is never returned. One photo per call.
 */
export async function readArtworkPhotoFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId?: string,
): Promise<ArtworkPhotoRead> {
  const read = await readArtwork(catalogueId, artworkId, userId, false);
  if (read.status !== "ok" || read.artwork.deletedAt != null) {
    throw new ApiError("not-found", "The artwork does not exist");
  }
  const photos = read.artwork.photos;
  const photo =
    entryId === undefined
      ? photos[0]
      : photos.find((candidate) => candidate.id === entryId);
  if (photo === undefined) {
    throw new ApiError("not-found", "The photo does not exist");
  }
  const catalogue = await loadCatalogue(catalogueId);
  if (!catalogue) {
    throw new ApiError("not-found", "The artwork does not exist");
  }
  // The object key comes from the key algebra, never from the URL the
  // serialized photo carries: that URL is the proxy's, not storage's.
  const namespaceId = mediaNamespaceOf(catalogue);
  for (const variant of variantsInReadOrder(photo)) {
    const extension = extensionFor(variant.contentType);
    if (extension === null) {
      throw new ApiError(
        "internal",
        "A recorded photo Variant has an unrecognized content type",
      );
    }
    const key = finalPhotoKey(
      namespaceId,
      catalogueId,
      artworkId,
      photo.id,
      variant.key,
      extension,
    );
    let object;
    try {
      object = await readObject(key);
    } catch (error) {
      // A recorded Variant whose object is gone is the same fallback as a
      // Variant the photo never had; any other storage failure is real.
      if (isObjectMissing(error)) continue;
      throw error;
    }
    const index = photos.indexOf(photo) + 1;
    return {
      kind: "image",
      data: Buffer.from(object.bytes).toString("base64"),
      mimeType: object.contentType ?? variant.contentType,
      caption:
        `Photo ${index} of ${photos.length} — ${photo.name} ` +
        `(${read.artwork.title} by ${read.artwork.artistName}), ` +
        `${variant.width}×${variant.height} px.`,
    };
  }
  throw new ApiError("not-found", "The photo does not exist");
}
