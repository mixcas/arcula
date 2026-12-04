// The Agent's photo road: reserve one entry, then complete it.
//
// The bytes never touch this app. `reservePhotoFor` checks membership, the
// work and the ten-photo cap, mints the entry id and answers one presigned
// PUT; the agent writes straight to storage; `completePhotoFor` validates the
// stored object through the same media cores the routes use and appends the
// entry to the work's photo sequence.
//
// The append is its own core because ticket 406's URL attach ends in exactly
// the same place, and a tool that replayed a save route would be a second copy
// of the sequence writer, the global entry-id check and the post-commit
// deletes to keep in step. The order is the save's: the retry question comes
// first, then the cap, then the free-id check, then one transaction that
// promotes and orders, then the staged objects are deleted after commit.
//
// A retry is a no-op only for an entry already on THIS work. The staged object
// is gone by then, so the check must precede the staging lookup or a harmless
// retry would answer not-found. An entry attached to another work is refused
// rather than moved: entry ids are global primary keys, and reassigning one
// would silently take a photo off the work that holds it.

import { asc, eq } from "drizzle-orm";
import { artworkPhotos as artworkPhotosTable } from "@arcula/db";
import {
  MAX_ARTWORK_PHOTOS,
  checkDeclaredUpload,
  type ArtworkRead,
  type MediaPresignResponse,
} from "@arcula/shared";
import { processMediaFor, stageMediaFor } from "./artworkMedia";
import { assertEntriesFree } from "./artworkRows";
import { tooMany, writePhotoSequence } from "./artworkSequence";
import { readSavedArtwork } from "./artworkWrite";
import { memberArtworkFor } from "./authorize";
import { db } from "./db";
import { ApiError } from "./errors";
import { safeTx } from "./http";
import { mintId } from "./ids";
import { declaredUploadRefusal } from "./media/declaredUpload";
import { deleteObject } from "./storage";

/** A Deleted work keeps its rows but takes no new media: restore it first. */
export function assertLiveArtwork(artwork: { deletedAt: Date | null }): void {
  if (artwork.deletedAt !== null) {
    throw new ApiError("not-found", "The artwork does not exist");
  }
}

/**
 * The ten-photo cap, asked before anything is staged or written.
 *
 * The append asks it again after the retry rule: a retry of the tenth photo is
 * a no-op, not an eleventh. The reservation, the completion and the URL road
 * also ask it before their work so a call that cannot attach spends no upload,
 * no decode and no outbound fetch.
 */
function assertPhotoRoom(count: number): void {
  if (count >= MAX_ARTWORK_PHOTOS) {
    throw tooMany("photos", MAX_ARTWORK_PHOTOS);
  }
}

/** The same cap, counted from the work's rows. */
export async function assertPhotoCapacity(artworkId: string): Promise<void> {
  const current = await db
    .select({ id: artworkPhotosTable.id })
    .from(artworkPhotosTable)
    .where(eq(artworkPhotosTable.artworkId, artworkId));
  assertPhotoRoom(current.length);
}

/** Where an entry id already lives: on this work, on another, or nowhere. */
async function placementFor(
  entryId: string,
  artworkId: string,
): Promise<"same" | "other" | null> {
  const [row] = await db
    .select({ artworkId: artworkPhotosTable.artworkId })
    .from(artworkPhotosTable)
    .where(eq(artworkPhotosTable.id, entryId))
    .limit(1);
  if (!row) return null;
  return row.artworkId === artworkId ? "same" : "other";
}

const entryTaken = (entryId: string): ApiError =>
  new ApiError(
    "validation",
    `The entry id "${entryId}" belongs to another artwork`,
    { fields: { entryId: "This entry id belongs to another artwork" } },
  );

/** The work's photos in their order, with the names the sequence writer keeps. */
async function currentPhotos(
  artworkId: string,
): Promise<{ id: string; order: number; name: string }[]> {
  return db
    .select({
      id: artworkPhotosTable.id,
      order: artworkPhotosTable.order,
      name: artworkPhotosTable.name,
    })
    .from(artworkPhotosTable)
    .where(eq(artworkPhotosTable.artworkId, artworkId))
    .orderBy(asc(artworkPhotosTable.order));
}

/**
 * Append one already-staged photo to the end of a work's sequence and answer
 * the work as it now reads.
 *
 * This is the completion path's last step and ticket 406's URL attach's last
 * step. It is safe to call directly: membership, the Deleted check, the retry
 * no-op, the cap and the global entry-id rule are all repeated here, so a
 * caller cannot reach the sequence writer past one of them.
 */
export async function appendPhotoFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  name: string,
): Promise<ArtworkRead> {
  const { catalogue, artwork } = await memberArtworkFor(
    userId,
    catalogueId,
    artworkId,
  );
  assertLiveArtwork(artwork);

  // Retry first: the staged object was deleted after the first completion, so
  // anything read from staging now would answer not-found for a photo that is
  // already attached. The cap check must not see a retry of the tenth photo
  // either.
  const placement = await placementFor(entryId, artworkId);
  if (placement === "same") {
    return readSavedArtwork(catalogueId, artworkId, userId);
  }
  if (placement === "other") {
    throw entryTaken(entryId);
  }

  const current = await currentPhotos(artworkId);
  assertPhotoRoom(current.length);
  // The whole table, not only this work: an id attached elsewhere must never
  // become a second row whose conflict branch leaves the first work's photo
  // in place.
  await assertEntriesFree("photo", [entryId]);

  const stagedKeys = await safeTx(async (tx) => {
    const written = await writePhotoSequence(
      tx,
      catalogue,
      userId,
      artworkId,
      [
        ...current.map((row) => ({ entryId: row.id, name: row.name })),
        { entryId, name },
      ],
      current,
    );
    return written.stagedKeys;
  });
  // Never inside the transaction: a rollback must leave the staged objects for
  // the sweep, not delete the only copy of an entry that was not committed.
  for (const key of stagedKeys) {
    await deleteObject(key);
  }
  return readSavedArtwork(catalogueId, artworkId, userId);
}

/**
 * Reserve one photo entry against an existing work and answer the upload
 * target.
 *
 * The id is minted here, never by the agent: it becomes a staged key segment
 * and the photo's primary key. The declaration is judged before the cap so a
 * bad type is reported as a type failure even on a full work; the cap is
 * judged before presigning because a URL handed out to an entry that cannot
 * attach is only a staging object for the sweep to collect.
 *
 * The display name is deliberately not part of the declaration: it is
 * completion's argument, so the agent sends one signed header — the content
 * type — and the name metadata stays off the object.
 */
export async function reservePhotoFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  contentType: string,
  size: number,
): Promise<MediaPresignResponse> {
  const { catalogue, artwork } = await memberArtworkFor(
    userId,
    catalogueId,
    artworkId,
  );
  assertLiveArtwork(artwork);

  const verdict = checkDeclaredUpload("photo", contentType, size);
  if (verdict !== "allowed") {
    throw declaredUploadRefusal(verdict);
  }

  await assertPhotoCapacity(artworkId);

  const entryId = mintId();
  // Staging discards any earlier objects under this entry before presigning;
  // for a freshly minted id that is the rule holding, not a case that occurs.
  return stageMediaFor(
    userId,
    catalogue.id,
    artworkId,
    { entryId, contentType, size },
    "photo",
  );
}

/**
 * Complete one reserved photo: validate the stored object, generate its
 * Variants, append it last and answer the work as it now reads.
 *
 * The retry and cross-work questions are asked before staging is touched, for
 * the same reason the append asks them: a completed entry's staged object is
 * already gone. The cap is checked before process so the eleventh photo is
 * refused without decoding a file or writing Variants that cannot attach.
 * `processMediaFor` is the authoritative measurement of type and length, and
 * it carries the 50 MP decode ceiling; the display name falls back to the
 * name process decoded, which is "untitled" for a reservation that sent none.
 */
export async function completePhotoFor(
  userId: string,
  catalogueId: string,
  artworkId: string,
  entryId: string,
  name?: string,
): Promise<ArtworkRead> {
  const { catalogue, artwork } = await memberArtworkFor(
    userId,
    catalogueId,
    artworkId,
  );
  assertLiveArtwork(artwork);

  const placement = await placementFor(entryId, artworkId);
  if (placement === "same") {
    return readSavedArtwork(catalogueId, artworkId, userId);
  }
  if (placement === "other") {
    throw entryTaken(entryId);
  }

  await assertPhotoCapacity(artworkId);

  const processed = await processMediaFor(
    userId,
    catalogue.id,
    artworkId,
    entryId,
    "photo",
  );
  return appendPhotoFor(
    userId,
    catalogue.id,
    artworkId,
    entryId,
    name ?? processed.name,
  );
}
